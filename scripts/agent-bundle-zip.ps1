# Bounded ZIP extraction: validate every member before creating the destination.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Pack', 'Extract')][string]$Mode,
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][string]$Directory
)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'PowerShell 7 is required.' }
function Get-ZipPath([string]$Value) {
    $absolute = [IO.Path]::GetFullPath($Value)
    if ($IsMacOS -and $absolute -cmatch '^(/var|/tmp)(?:/|$)') {
        $aliasPath = $Matches[1]
        $aliasTarget = ([IO.FileInfo]::new($aliasPath)).LinkTarget
        if ($aliasTarget -cin @("private$aliasPath", "/private$aliasPath") -and
            (& /usr/bin/stat -f %u $aliasPath) -ceq '0') {
            return "/private$absolute"
        }
    }
    return $absolute
}
$archivePath = Get-ZipPath $Archive
$directoryPath = Get-ZipPath $Directory
function Assert-NoLink([string]$Target) {
    for ($current = $Target; $current; $current = [IO.Path]::GetDirectoryName($current)) {
        if ((Test-Path -LiteralPath $current) -and ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'ZIP paths must not follow links.'
        }
    }
}
Assert-NoLink $archivePath
Assert-NoLink $directoryPath
if ($Mode -eq 'Pack') {
    if (Test-Path -LiteralPath $archivePath) { throw 'Archive already exists.' }
    if (-not (Test-Path -LiteralPath $directoryPath -PathType Container)) { throw 'Missing package directory.' }
    foreach ($item in Get-ChildItem -LiteralPath $directoryPath -Recurse -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Package includes a link.' }
    }
    $temporaryDirectory = [IO.Path]::Combine([IO.Path]::GetDirectoryName($archivePath), '.maestro-pack-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $temporaryDirectory -ErrorAction Stop | Out-Null
    $partial = [IO.Path]::Combine($temporaryDirectory, 'archive.zip')
    $packError = $null
    try {
        [IO.Compression.ZipFile]::CreateFromDirectory($directoryPath, $partial, [IO.Compression.CompressionLevel]::Fastest, $false)
        $digest = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant()
        [IO.File]::Move($partial, $archivePath)
        Write-Output $digest
    } catch {
        $packError = $_
        throw
    } finally {
        try {
            if ([IO.File]::Exists($partial)) { [IO.File]::Delete($partial) }
            [IO.Directory]::Delete($temporaryDirectory)
        } catch {
            if (!$packError) { throw }
            Write-Warning ('Could not remove the temporary ZIP directory: ' + $_.Exception.Message) -WarningAction Continue
        }
    }
    exit 0
}
if (Test-Path -LiteralPath $directoryPath) { throw 'Extraction destination must not exist.' }
if (!(Test-Path -LiteralPath $archivePath -PathType Leaf)) { throw 'ZIP archive must be an existing file.' }
if ((Get-Item -LiteralPath $archivePath).Length -gt 2GB) { throw 'ZIP exceeds 2 GiB.' }
$ownedStaging = $false
$extractError = $null
$zip = [IO.Compression.ZipFile]::OpenRead($archivePath)
try {
    $members = [Collections.Generic.Dictionary[string,bool]]::new([StringComparer]::OrdinalIgnoreCase)
    [long]$total = 0
    if ($zip.Entries.Count -gt 50000) { throw 'Too many ZIP entries.' }
    foreach ($entry in $zip.Entries) {
        $name = $entry.FullName
        $isDirectory = $name.EndsWith('/')
        $relative = if ($isDirectory) { $name.Substring(0, $name.Length - 1) } else { $name }
        if (-not $relative -or $relative.Length -gt 1000 -or $relative -match '[\\:<>"|?*\x00-\x1f\x7f]' -or $relative.StartsWith('/')) { throw 'Unsafe ZIP path.' }
        foreach ($part in $relative.Split('/')) {
            if (-not $part -or $part -in '.', '..' -or $part -match '[. ]$' -or $part -match '^(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)') { throw 'Unsafe ZIP path component.' }
        }
        if ($members.ContainsKey($relative)) { throw 'Duplicate ZIP path.' }
        $members.Add($relative, $isDirectory)
        $unixType = ($entry.ExternalAttributes -shr 16) -band 0xf000
        if ($unixType -notin 0, 0x8000, 0x4000 -or ($entry.ExternalAttributes -band 0x400)) { throw 'ZIP links and special entries are forbidden.' }
        if ($entry.Length -lt 0 -or ($isDirectory -and $entry.Length -ne 0)) { throw 'Invalid ZIP member length.' }
        $total += $entry.Length
        if ($total -gt 2GB) { throw 'Expanded ZIP exceeds 2 GiB.' }
    }
    foreach ($name in $members.Keys) {
        $parent = $name
        while ($parent.Contains('/')) {
            $parent = $parent.Substring(0, $parent.LastIndexOf('/'))
            if ($members.ContainsKey($parent) -and -not $members[$parent]) { throw 'ZIP file/directory path conflict.' }
        }
    }
    $destinationParent = [IO.Path]::GetDirectoryName($directoryPath)
    [IO.Directory]::CreateDirectory($destinationParent) | Out-Null
    $stagingName = '.maestro-extract-' + [Guid]::NewGuid().ToString('N')
    $staging = [IO.Path]::Combine($destinationParent, $stagingName)
    New-Item -ItemType Directory -Path $staging -ErrorAction Stop | Out-Null
    $ownedStaging = $true
    foreach ($entry in $zip.Entries) {
        $target = [IO.Path]::GetFullPath((Join-Path $staging $entry.FullName))
        $relativeTarget = [IO.Path]::GetRelativePath($staging, $target)
        if ($relativeTarget -eq '..' -or $relativeTarget.StartsWith('..' + [IO.Path]::DirectorySeparatorChar) -or [IO.Path]::IsPathRooted($relativeTarget)) { throw 'ZIP path escaped extraction root.' }
        if ($entry.FullName.EndsWith('/')) { [IO.Directory]::CreateDirectory($target) | Out-Null; continue }
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
        $inputStream = $entry.Open()
        $outputStream = $null
        try {
            $outputStream = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            $buffer = [byte[]]::new(65536)
            [long]$copied = 0
            while (($count = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $copied += $count
                if ($copied -gt $entry.Length) { throw 'ZIP member exceeded declared size.' }
                $outputStream.Write($buffer, 0, $count)
            }
            if ($copied -ne $entry.Length) { throw 'Truncated ZIP member.' }
        } finally { if ($outputStream) { $outputStream.Dispose() }; $inputStream.Dispose() }
    }
    [IO.Directory]::Move($staging, $directoryPath)
    $ownedStaging = $false
} catch {
    $extractError = $_
    throw
} finally {
    try {
        $zip.Dispose()
        if ($ownedStaging) {
            Assert-NoLink $staging
            $resolved = (Get-Item -LiteralPath $staging -Force).FullName
            if ([IO.Path]::GetDirectoryName($resolved) -ne $destinationParent -or [IO.Path]::GetFileName($resolved) -ne $stagingName) {
                throw 'Unexpected extraction staging directory during cleanup.'
            }
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    } catch {
        if (!$extractError) { throw }
        Write-Warning ('Could not remove the extraction staging directory: ' + $_.Exception.Message) -WarningAction Continue
    }
}
