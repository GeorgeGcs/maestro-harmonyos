# Shared local reservation only. Release and recovery decisions belong to the caller's verifier.
function Assert-DeviceReservationPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    $current = [IO.Path]::GetFullPath($Path)
    while ($current) {
        if ((Test-Path -LiteralPath $current) -and
            (((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
            throw 'Device reservation paths must not follow links.'
        }
        $current = [IO.Path]::GetDirectoryName($current)
    }
}

function Assert-DeviceReservationState {
    param($State, [string]$DeviceId)
    $uuid = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    if ($null -eq $State -or $State.protocol -ne 'maestro.harmonyos.ci-device' -or $State.schemaVersion -ne 1 -or
        $State.deviceId -cne $DeviceId -or $State.state -notin @('launching', 'running', 'needs_inspection', 'released') -or
        $State.launchId -notmatch $uuid) { throw 'Existing device reservation state is invalid; it was retained.' }
    $kind = if ($State.kind) { [string]$State.kind } else { 'single' }
    if ($kind -eq 'single') {
        if ($State.runId -notmatch $uuid -or $State.attemptId -notmatch $uuid -or
            -not [IO.Path]::IsPathRooted([string]$State.controlRecordPath)) { throw 'Single-run reservation identity is invalid.' }
    } elseif ($kind -eq 'validation') {
        if ($State.unitInvocationId -notmatch $uuid -or $State.unitInvocationId -cne $State.launchId -or
            -not [IO.Path]::IsPathRooted([string]$State.controlIndexPath) -or
            $null -ne $State.runId -or $null -ne $State.attemptId -or $null -ne $State.controlRecordPath) {
            throw 'Validation reservation identity is invalid.'
        }
    } else { throw 'Unsupported device reservation kind.' }
}

function Read-DeviceReservationState {
    param([Parameter(Mandatory = $true)]$Reservation)
    Assert-DeviceReservationPath $Reservation.StatePath
    if (-not (Test-Path -LiteralPath $Reservation.StatePath)) { return $null }
    $item = Get-Item -LiteralPath $Reservation.StatePath
    if ($item.PSIsContainer -or $item.Length -gt 4MB) { throw 'Device reservation state is not a bounded file.' }
    $value = Get-Content -LiteralPath $Reservation.StatePath -Raw -Encoding UTF8 | ConvertFrom-Json
    Assert-DeviceReservationState $value $Reservation.DeviceId
    return $value
}

function Write-DeviceReservationState {
    param([Parameter(Mandatory = $true)]$Reservation, [Parameter(Mandatory = $true)]$State)
    Assert-DeviceReservationState $State $Reservation.DeviceId
    Assert-DeviceReservationPath $Reservation.StatePath
    $temporary = Join-Path $Reservation.Directory ('.' + [guid]::NewGuid().ToString('N') + '.pending')
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($State | ConvertTo-Json -Depth 32))
    try {
        $stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
        if ([IO.File]::Exists($Reservation.StatePath)) { [IO.File]::Replace($temporary, $Reservation.StatePath, [NullString]::Value) }
        else { [IO.File]::Move($temporary, $Reservation.StatePath) }
        $Reservation.State = $State
    } finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
}

function Open-DeviceReservation {
    param(
        [Parameter(Mandatory = $true)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$')][string]$DeviceId,
        [Parameter(Mandatory = $true)][string]$DeviceStateDirectory,
        [Parameter(Mandatory = $true)][string]$ProjectRoot,
        [string]$ArtifactsRoot
    )
    $directory = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DeviceStateDirectory))
    foreach ($forbidden in @($ProjectRoot, $ArtifactsRoot)) {
        if ([string]::IsNullOrWhiteSpace($forbidden)) { continue }
        $root = [IO.Path]::GetFullPath($forbidden).TrimEnd('\', '/')
        Assert-DeviceReservationPath $root
        if ($directory -ieq $root -or $directory.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'DeviceStateDirectory must be outside the checkout and disposable artifacts.'
        }
    }
    Assert-DeviceReservationPath $directory
    $null = [IO.Directory]::CreateDirectory($directory)
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { $key = ([BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($DeviceId)))).Replace('-', '').ToLowerInvariant() }
    finally { $hasher.Dispose() }
    $lockPath = Join-Path $directory ($key + '.ci.lock')
    Assert-DeviceReservationPath $lockPath
    $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    $reservation = [pscustomobject]@{ DeviceId = $DeviceId; Directory = $directory; StatePath = (Join-Path $directory ($key + '.json')); Lock = $lock; State = $null }
    try { $reservation.State = Read-DeviceReservationState $reservation; return $reservation }
    catch { $lock.Dispose(); throw }
}

function Close-DeviceReservation {
    param([Parameter(Mandatory = $true)]$Reservation)
    if ($null -ne $Reservation.Lock) { $Reservation.Lock.Dispose(); $Reservation.Lock = $null }
}

function Select-RegisteredDevice {
    param([string]$Inventory, [string]$DeviceStateDirectory, [string]$ProjectRoot,
        [string]$Kind, [string]$System, [int]$MinApi, [int]$MaxApi, [int]$WaitSeconds, [string]$DiagnosticsRoot,
        [string[]]$ExcludeDeviceIds)
    $inventoryPath = (Get-Item -LiteralPath $Inventory -ErrorAction Stop).FullName
    $state = (Get-Item -LiteralPath $DeviceStateDirectory -ErrorAction Stop).FullName
    $lib = Join-Path $ProjectRoot '.upstream/maestro/maestro-cli/build/install/maestro/lib'
    $java = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/java.exe' }
        else { (Get-Command java -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }
    $option = @('--enable-native-access=ALL-UNNAMED', '-Dfile.encoding=UTF-8', '-classpath', (Join-Path $lib '*'),
        'maestro.cli.AppKt', '--platform', 'harmonyos', 'harmonyos-device-pool', '--inventory', $inventoryPath,
        '--state-directory', $state, '--wait-seconds', [string]$WaitSeconds)
    if ($Kind) { $option += @('--kind', $Kind) }
    if ($System) { $option += @('--system', $System) }
    if ($MinApi -gt 0) { $option += @('--min-api', [string]$MinApi) }
    if ($MaxApi -gt 0) { $option += @('--max-api', [string]$MaxApi) }
    foreach ($id in $ExcludeDeviceIds) { $option += @('--exclude-device', $id) }
    $analytics = $env:MAESTRO_CLI_NO_ANALYTICS
    try {
        $env:MAESTRO_CLI_NO_ANALYTICS = '1'
        $PSNativeCommandUseErrorActionPreference = $false
        $response = & $java @option
        $code = $LASTEXITCODE
    } finally { $env:MAESTRO_CLI_NO_ANALYTICS = $analytics }
    $stdout = $response -join "`n"
    $decision = $null
    if ($stdout.TrimStart().StartsWith('{')) {
        try { $decision = $stdout | ConvertFrom-Json -ErrorAction Stop } catch { }
    }
    if ($decision -and $decision.protocol -is [string] -and $decision.protocol -ceq 'maestro.harmonyos.device-pool' -and
        ($decision.schemaVersion -is [int] -or $decision.schemaVersion -is [long]) -and $decision.schemaVersion -eq 1) {
        if ($code -eq 0 -and $decision.status -is [string] -and $decision.status -ceq 'selected' -and
            $decision.device -and $decision.device.id -is [string] -and
            $decision.device.id -match '\A[A-Za-z0-9][A-Za-z0-9._:-]{0,255}\z') {
            return $decision.device.id
        }
        if ($decision.error -and $decision.error.code -is [string] -and $decision.error.code -cmatch '\A[A-Z][A-Z0-9_]{0,99}\z') {
            throw ("Device allocation failed: {0} (exit code {1})." -f $decision.error.code, $code)
        }
    }
    $reason = "Invalid device-pool response (exit code $code)."
    if ($DiagnosticsRoot) {
        try {
            $null = [IO.Directory]::CreateDirectory($DiagnosticsRoot)
            $name = 'device-pool-' + [guid]::NewGuid().ToString('N') + '.stdout.log'
            $stream = [IO.File]::Open((Join-Path $DiagnosticsRoot $name), 'CreateNew', 'Write', 'Read')
            try {
                $bytes = [Text.Encoding]::UTF8.GetBytes($stdout)
                $stream.Write($bytes, 0, $bytes.Length)
            } finally { $stream.Dispose() }
            $reason += " See $name in the local artifact directory."
        } catch { $reason += ' The local device-pool diagnostic could not be saved.' }
    }
    throw $reason
}

function Open-RegisteredDeviceReservation {
    param([string]$Inventory, [string]$DeviceStateDirectory, [string]$ProjectRoot, [string]$ArtifactsRoot,
        [string]$Kind, [string]$System, [int]$MinApi, [int]$MaxApi, [int]$WaitSeconds)
    $elapsed = [Diagnostics.Stopwatch]::StartNew()
    $excluded = [Collections.Generic.List[string]]::new()
    $remaining = $WaitSeconds
    do {
        $deviceId = Select-RegisteredDevice $Inventory $DeviceStateDirectory $ProjectRoot $Kind $System $MinApi $MaxApi $remaining `
            -DiagnosticsRoot $ArtifactsRoot -ExcludeDeviceIds $excluded.ToArray()
        if ($excluded.Contains($deviceId)) { throw 'The device pool returned a previously excluded candidate.' }
        $candidate = $null
        try {
            $candidate = Open-DeviceReservation -DeviceId $deviceId -DeviceStateDirectory $DeviceStateDirectory `
                -ProjectRoot $ProjectRoot -ArtifactsRoot $ArtifactsRoot
        } catch {
            $failure = $_.Exception.GetBaseException()
            if ($failure -isnot [IO.IOException] -or ($failure.HResult -band 0xffff) -notin 32, 33) { throw }
        }
        if ($candidate) {
            if (!$candidate.State -or $candidate.State.state -eq 'released') { return $candidate }
            Close-DeviceReservation $candidate
        }
        $excluded.Add($deviceId)
        # With no polling budget, one fresh probe can choose a different candidate.
        if ($WaitSeconds -gt 0) {
            $remaining = [int][Math]::Floor($WaitSeconds - $elapsed.Elapsed.TotalSeconds)
        }
    } while (($WaitSeconds -eq 0 -and $excluded.Count -eq 1) -or ($remaining -gt 0 -and $excluded.Count -lt 32))
    throw 'Device allocation did not obtain a reservation. No device was dispatched.'
}
