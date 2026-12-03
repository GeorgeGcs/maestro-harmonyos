[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$AttemptDirectory,
    [Parameter(Mandatory)][string]$FfmpegPath,
    [Parameter(Mandatory)][string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $AttemptDirectory).FullName
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$index = Get-Content -LiteralPath (Join-Path $root 'evidence-index.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$result = Get-Content -LiteralPath (Join-Path $root 'result.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (!$result.data.runId -or !$result.data.attemptId -or $index.data.runId -cne $result.data.runId -or
    $index.data.attemptId -cne $result.data.attemptId) {
    throw 'Recording index does not belong to the requested attempt.'
}
$names = 'hmos-components-01-input.mp4', 'hmos-components-02-button.mp4', 'hmos-components-03-dialog.mp4'
$refs = @($index.data.entries | ForEach-Object { $_.evidence } | Where-Object { $_.kind -eq 'video' -and $_.state -eq 'available' })
$files = @{}
foreach ($ref in $refs) {
    if ($ref.path -notmatch '^flows/[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{6}/hmos-code-lab-recorded-component-suite/startRecording/([^/\\:]+)$') {
        throw "Unexpected recording path: $($ref.path)"
    }
    $name = $Matches[1]
    if ($name -cnotin $names -or $files.ContainsKey($name)) { throw "Unexpected or duplicate recording: $name" }
    $file = Get-Item -LiteralPath (Join-Path $root $ref.path)
    for ($item = $file; $item.FullName -ne $root; $item = Get-Item -LiteralPath (Split-Path $item.FullName -Parent)) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked evidence path: $($item.FullName)" }
    }
    if ((Get-FileHash -LiteralPath $file.FullName).Hash -ine $ref.sha256) { throw "Original video digest differs: $name" }
    $files[$name] = $file.FullName
}
if ($files.Count -ne $names.Count) { throw 'Expected the input, button and dialog recordings from this attempt.' }
$decoder = (Get-Item -LiteralPath $FfmpegPath).FullName
$verifier = (Resolve-Path (Join-Path $PSScriptRoot '../../scripts/verify-recording.ps1')).Path
$reportDirectory = Join-Path $output ('segments-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($reportDirectory)
$reports = foreach ($name in $names) {
    $pointer = Join-Path $reportDirectory ($name + '.json')
    $null = & $verifier -InputPath $files[$name] -FfmpegPath $decoder -OutputDirectory $reportDirectory -ReportPointerPath $pointer
    if ($LASTEXITCODE -ne 0) { throw "Full-frame decode failed: $name" }
    $saved = Get-Content -LiteralPath $pointer -Raw -Encoding UTF8 | ConvertFrom-Json
    [ordered]@{ path = $saved.reportPath; sha256 = $saved.reportSha256 }
}
$review = [ordered]@{ runId = $result.data.runId; attemptId = $result.data.attemptId; videoReports = @($reports) }
$reviewPath = Join-Path $reportDirectory 'segments.json'
[IO.File]::WriteAllText($reviewPath, ($review | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
Write-Output $reviewPath
