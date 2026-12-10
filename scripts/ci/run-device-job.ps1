#Requires -Version 7.0
[CmdletBinding()]
param(
    [string]$SuiteTemplate = $env:MAESTRO_CI_SUITE_TEMPLATE,
    [string]$DeviceId = $env:MAESTRO_CI_DEVICE_ID,
    [string]$DeviceInventory = $env:MAESTRO_CI_DEVICE_INVENTORY,
    [ValidateSet('phone','tablet','emulator')][string]$DeviceKind = $env:MAESTRO_CI_DEVICE_KIND,
    [ValidateSet('harmonyos','openharmony')][string]$DeviceSystem = $env:MAESTRO_CI_DEVICE_SYSTEM,
    [ValidateRange(0,999)][int]$MinDeviceApi = [int]$env:MAESTRO_CI_MIN_DEVICE_API,
    [ValidateRange(0,999)][int]$MaxDeviceApi = [int]$env:MAESTRO_CI_MAX_DEVICE_API,
    [ValidateRange(0,120)][int]$DeviceWaitSeconds = [int]$env:MAESTRO_CI_DEVICE_WAIT_SECONDS,
    [string]$DeviceStateDirectory = $env:MAESTRO_CI_DEVICE_STATE,
    [string]$RawArtifactsRoot = $env:MAESTRO_CI_RAW_ROOT,
    [string]$ReportDirectory = 'artifacts/ci-device-report',
    [ValidateRange(1, 604800)][int]$RunTimeoutSeconds = 900,
    [ValidateRange(1, 604800)][int]$JobTimeoutSeconds = 1200
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$reportDir = [IO.Path]::GetFullPath($ReportDirectory, $root)
$report = [ordered]@{ commit = $null; status = 'failed'; stage = 'preflight'; execution = 'unknown'; deviceRelease = 'unconfirmed'; quality = 'unknown'; error = $null }
$jobExit = 1
function Stop-DeviceJob([string]$Reason) {
    # These messages are supplied by the job itself and contain no runner paths or suite content.
    $report.error = @{ message = $Reason; stage = $report.stage }
    throw $Reason
}
try {
    $null = [IO.Directory]::CreateDirectory($reportDir)
    if (!$IsWindows) { Stop-DeviceJob 'This device job requires a Windows runner.' }
    $report.commit = (& git -C $root rev-parse HEAD)
    if ($LASTEXITCODE -ne 0) { Stop-DeviceJob 'Could not read the source commit.' }
    if (!$SuiteTemplate -or ([bool]$DeviceId -eq [bool]$DeviceInventory) -or !$DeviceStateDirectory -or !$RawArtifactsRoot -or !$env:MAESTRO_HARMONYOS_HDC) {
        Stop-DeviceJob 'Configure the runner with suite, exactly one of device ID or inventory, state, raw artifact and HDC settings.'
    }
    if (!(Test-Path -LiteralPath $env:MAESTRO_HARMONYOS_HDC -PathType Leaf)) { Stop-DeviceJob 'The configured HDC executable is missing.' }
    foreach ($directory in @($DeviceStateDirectory, $RawArtifactsRoot)) {
        if (![IO.Path]::IsPathFullyQualified($directory)) { Stop-DeviceJob 'Runner state and raw artifact paths must be absolute.' }
        $full = [IO.Path]::GetFullPath($directory).TrimEnd('\', '/')
        if ($full -eq $root -or $full.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
            Stop-DeviceJob 'Keep runner state and raw artifacts outside the checkout.'
        }
    }
    $rawRoot = [IO.Path]::GetFullPath($RawArtifactsRoot).TrimEnd('\', '/')
    $stateRoot = [IO.Path]::GetFullPath($DeviceStateDirectory).TrimEnd('\', '/')
    $separator = [IO.Path]::DirectorySeparatorChar
    if ($rawRoot -eq $stateRoot -or $rawRoot.StartsWith($stateRoot + $separator, [StringComparison]::OrdinalIgnoreCase) -or
        $stateRoot.StartsWith($rawRoot + $separator, [StringComparison]::OrdinalIgnoreCase)) {
        Stop-DeviceJob 'Keep the device state and raw artifact directories separate.'
    }
    $runKey = [guid]::NewGuid().ToString()
    $report.localRunKey = $runKey
    $privateRun = Join-Path $rawRoot $runKey
    $null = New-Item -ItemType Directory -Path $privateRun
    $template = [IO.Path]::GetFullPath($SuiteTemplate, $root)
    $templateDirectory = Split-Path -Parent $template
    $suite = Get-Content -LiteralPath $template -Raw | ConvertFrom-Json -AsHashtable
    if ($suite.schemaVersion -ne 2) { Stop-DeviceJob 'A v2 suite template is required.' }
    $suite.flowPath = [IO.Path]::GetFullPath($suite.flowPath, $templateDirectory)
    $suite.sourceRoot = [IO.Path]::GetFullPath($suite.sourceRoot, $templateDirectory)
    foreach ($flow in $suite.expectedFlows) { $flow.path = [IO.Path]::GetFullPath($flow.path, $templateDirectory) }
    if ($suite.applicationFile) { $suite.applicationFile.path = [IO.Path]::GetFullPath($suite.applicationFile.path, $templateDirectory) }
    if ($suite.videoPolicy) {
        $suite.videoPolicy.requiredFlows = @($suite.videoPolicy.requiredFlows | ForEach-Object { [IO.Path]::GetFullPath($_, $templateDirectory) })
        $suite.videoPolicy.ffmpeg.path = [IO.Path]::GetFullPath($suite.videoPolicy.ffmpeg.path, $templateDirectory)
    }
    $report.stage = 'snapshot'
    $snapshot = Join-Path $privateRun 'build-observed.json'
    & node (Join-Path $root 'scripts/ci/snapshot-build.mjs') $snapshot $root *>&1 | Out-File -LiteralPath (Join-Path $privateRun 'snapshot.log') -Encoding utf8
    if ($LASTEXITCODE -ne 0) { Stop-DeviceJob 'Could not record the installed CLI. See the runner-local snapshot log.' }
    $suite.buildManifest = @{ path = $snapshot; sha256 = (Get-FileHash -LiteralPath $snapshot).Hash.ToLowerInvariant() }
    $manifest = Join-Path $privateRun 'suite.json'
    $suite | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM

    $report.stage = 'device-suite'
    $pwsh = (Get-Process -Id $PID).Path
    $targetOptions = if ($DeviceInventory) { @('-DeviceInventory', $DeviceInventory) } else { @('-DeviceId', $DeviceId) }
    if ($DeviceKind) { $targetOptions += @('-DeviceKind', $DeviceKind) }
    if ($DeviceSystem) { $targetOptions += @('-DeviceSystem', $DeviceSystem) }
    if ($MinDeviceApi) { $targetOptions += @('-MinDeviceApi', $MinDeviceApi) }
    if ($MaxDeviceApi) { $targetOptions += @('-MaxDeviceApi', $MaxDeviceApi) }
    if ($DeviceWaitSeconds) { $targetOptions += @('-DeviceWaitSeconds', $DeviceWaitSeconds) }
    $start = [Diagnostics.ProcessStartInfo]::new($pwsh)
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $arguments = @('-NoProfile', '-NonInteractive', '-File', (Join-Path $PSScriptRoot 'run-device-suite.ps1'),
        '-SuiteManifest', $manifest) + $targetOptions + @('-ArtifactsRoot', $privateRun, '-DeviceStateDirectory', $stateRoot,
        '-RunTimeoutSeconds', $RunTimeoutSeconds, '-JobTimeoutSeconds', $JobTimeoutSeconds)
    foreach ($argument in $arguments) { $start.ArgumentList.Add([string]$argument) }
    $child = $null
    $stdout = $null
    $stderr = $null
    try {
        $stdout = [IO.File]::Open((Join-Path $privateRun 'device-suite.log'), 'CreateNew', 'Write', 'Read')
        $stderr = [IO.File]::Open((Join-Path $privateRun 'device-suite.stderr.log'), 'CreateNew', 'Write', 'Read')
        $child = [Diagnostics.Process]::Start($start)
        $drain = [Threading.Tasks.Task[]]@($child.StandardOutput.BaseStream.CopyToAsync($stdout),
            $child.StandardError.BaseStream.CopyToAsync($stderr))
        if (!$child.WaitForExit($JobTimeoutSeconds * 1000)) {
            # A stopped host process does not confirm device release. Keep the durable launch record for reconciliation.
            Stop-DeviceJob 'Device suite exceeded its process deadline. Device release is unconfirmed.'
        }
        if (![Threading.Tasks.Task]::WaitAll($drain, 5000)) {
            Stop-DeviceJob 'Device suite output did not close. Check the runner-local logs.'
        }
        $jobExit = $child.ExitCode
    } finally {
        if ($null -ne $child) {
            try {
                if (!$child.HasExited) {
                    $child.Kill($true)
                    if (!$child.WaitForExit(5000)) { Write-Warning 'Device suite process termination is unconfirmed.' }
                }
            } catch { Write-Warning 'Could not confirm termination of the device suite process.' }
            finally { $child.Dispose() }
        }
        if ($null -ne $stderr) { $stderr.Dispose() }
        if ($null -ne $stdout) { $stdout.Dispose() }
    }
    $report.exitCode = $jobExit
    $invocations = @(Get-ChildItem -LiteralPath $privateRun -Directory -Filter 'ci-*')
    if ($invocations.Count -eq 1) {
        $resultPath = Join-Path $invocations[0].FullName 'ci-result.json'
        if (Test-Path -LiteralPath $resultPath -PathType Leaf) {
            $result = Get-Content -LiteralPath $resultPath -Raw | ConvertFrom-Json
            $report.execution = $result.execution
            if ($result.state -eq 'released') { $report.deviceRelease = 'released' }
            if ($result.quality) { $report.quality = $result.quality.status }
            $qualityPath = Join-Path $invocations[0].FullName 'ci-quality.json'
            if (Test-Path -LiteralPath $qualityPath -PathType Leaf) {
                $quality = Get-Content -LiteralPath $qualityPath -Raw | ConvertFrom-Json
                if ($quality.junit) { $report.junit = @{ tests = [int]$quality.junit.tests; failures = [int]$quality.junit.failures } }
            }
        }
    }
    if ($jobExit -eq 0 -and $report.deviceRelease -eq 'released' -and $report.quality -eq 'passed') {
        $report.status = 'passed'
    } elseif ($jobExit -eq 0) { $jobExit = 1 }
} catch {
    if (!$report.error) {
        # PowerShell and JSON exception messages may contain private paths or pieces of the input.
        $report.error = @{ stage = $report.stage; type = $_.Exception.GetType().Name; code = $_.CategoryInfo.Category.ToString()
            message = ('Device job ' + $report.stage + ' failed during ' + $_.CategoryInfo.Activity + '.') }
        if ($privateRun) {
            try { $_.Exception.Message | Set-Content -LiteralPath (Join-Path $privateRun 'job-error.log') -Encoding utf8NoBOM }
            catch { Write-Warning 'Could not preserve the detailed error in the private run directory.' }
        }
    }
    Write-Host ('Device CI failed: ' + $report.error.message)
    $jobExit = 1
} finally {
    $report.exitCode = $jobExit
    if ($jobExit -ne 0 -and !$report.error) {
        $report.error = @{ stage = $report.stage; message = 'Device execution or its result verification failed. See runner-local device-suite.log and device-suite.stderr.log.' }
    }
    try { $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $reportDir 'device-job.json') -Encoding utf8NoBOM }
    catch {
        Write-Error -ErrorAction Continue ('Could not write device-job.json (' + $_.Exception.GetType().Name + '). Job stage: ' + $report.stage)
        $jobExit = 1
    }
    Write-Host ("Device CI: {0}; execution: {1}; release: {2}; local run: {3}" -f $report.status, $report.execution, $report.deviceRelease, $report.localRunKey)
}
exit $jobExit
