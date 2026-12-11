[CmdletBinding()]
param([ValidateSet('Device', 'Build')][string]$Scope = 'Device', [string]$HdcPath)

$ErrorActionPreference = 'Stop'
$checks = [System.Collections.Generic.List[object]]::new()

function Read-ToolVersion {
    param([string]$Executable, [string]$VersionArgument)
    $versionProcess = [System.Diagnostics.Process]::new()
    $versionProcess.StartInfo.FileName = $Executable
    $versionProcess.StartInfo.Arguments = $VersionArgument
    $versionProcess.StartInfo.UseShellExecute = $false
    $versionProcess.StartInfo.CreateNoWindow = $true
    $versionProcess.StartInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $versionProcess.StartInfo.RedirectStandardOutput = $true
    $versionProcess.StartInfo.RedirectStandardError = $true
    try {
        $null = $versionProcess.Start()
        $outputTask = $versionProcess.StandardOutput.ReadToEndAsync()
        $errorTask = $versionProcess.StandardError.ReadToEndAsync()
        if (-not $versionProcess.WaitForExit(8000)) {
            try { if (-not $versionProcess.HasExited) { $versionProcess.Kill() } } catch { }
            if (-not $versionProcess.WaitForExit(2000)) {
                return [pscustomobject]@{ Success = $false; Output = ('Version probe timed out; exit not confirmed for PID ' + $versionProcess.Id) }
            }
            if (-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($outputTask, $errorTask), 1000)) {
                return [pscustomobject]@{ Success = $false; Output = 'Version probe timed out; process exited but output did not close' }
            }
            return [pscustomobject]@{ Success = $false; Output = 'Version probe timed out after 8 seconds; process exit confirmed' }
        }
        if (-not $outputTask.Wait(1000) -or -not $errorTask.Wait(1000)) {
            return [pscustomobject]@{ Success = $false; Output = 'Version output did not close in time' }
        }
        $versionText = ($outputTask.Result + $errorTask.Result).Trim()
        return [pscustomobject]@{ Success = ($versionProcess.ExitCode -eq 0); Output = $versionText }
    } catch {
        return [pscustomobject]@{ Success = $false; Output = 'Could not execute the version probe' }
    } finally {
        $versionProcess.Dispose()
    }
}

foreach ($toolName in @('git', 'java', 'node')) {
    $toolCommand = Get-Command $toolName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $executable = if ($toolName -eq 'java' -and $Scope -eq 'Build') {
        if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/java.exe' }
    } elseif ($toolCommand) { $toolCommand.Source }
    $toolState = 'MISSING'
    $toolDetail = 'Not found in PATH'
    if ($toolName -eq 'java' -and $Scope -eq 'Build') { $toolDetail = 'Set JAVA_HOME to a complete JDK 17' }
    if ($executable -and (Test-Path -LiteralPath $executable -PathType Leaf)) {
        $toolState = 'OK'
        $toolDetail = $executable
        if ($toolName -eq 'java') {
            $versionResult = Read-ToolVersion -Executable $executable -VersionArgument '-version'
            $versionOutput = $versionResult.Output
            $versionMatch = [regex]::Match($versionOutput, '"(?:1\.)?(\d+)[.\-"]')
            if (-not $versionResult.Success -or -not $versionMatch.Success -or [int]$versionMatch.Groups[1].Value -lt 17) {
                $toolState = 'CHECK_JDK_17_PLUS'
            } elseif ($Scope -eq 'Build' -and $versionMatch.Groups[1].Value -ne '17') {
                $toolState = 'CHECK_JDK_17'
            }
            $toolDetail = ($versionOutput -split '\r?\n')[0]
        } elseif ($toolName -eq 'node') {
            $versionResult = Read-ToolVersion -Executable $executable -VersionArgument '--version'
            $nodeVersion = $null
            if (-not $versionResult.Success) { $toolState = 'ERROR' }
            elseif (-not [version]::TryParse($versionResult.Output.TrimStart('v'), [ref]$nodeVersion) -or
                $nodeVersion -lt [version]'22.12') { $toolState = 'CHECK_NODE_22_12_PLUS' }
            $toolDetail = $versionResult.Output
        }
    }
    $checks.Add([pscustomobject]@{ Tool = $toolName; Status = $toolState; Detail = $toolDetail })
}

if ($Scope -eq 'Build') {
    $git = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $javac = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/javac.exe' }
    $bash = if ($git) { Join-Path (Split-Path (Split-Path $git.Source)) 'bin/bash.exe' }
    foreach ($tool in @(
        @{ Name = 'javac'; Path = $javac; Hint = 'Set JAVA_HOME to a complete JDK 17' },
        @{ Name = 'npm'; Path = $npm.Source; Hint = 'Install npm.cmd with Node.js' },
        @{ Name = 'Git Bash'; Path = $bash; Hint = 'Install Git for Windows with Git Bash' }
    )) {
        $found = $tool.Path -and (Test-Path -LiteralPath $tool.Path -PathType Leaf)
        $checks.Add([pscustomobject]@{ Tool = $tool.Name; Status = $(if ($found) { 'OK' } else { 'MISSING' }); Detail = $(if ($found) { $tool.Path } else { $tool.Hint }) })
    }
    $checks.Add([pscustomobject]@{ Tool = 'PowerShell'; Status = $(if ($PSVersionTable.PSVersion.Major -ge 7) { 'OK' } else { 'CHECK_POWERSHELL_7_PLUS' }); Detail = $PSVersionTable.PSVersion.ToString() })
} elseif ($HdcPath) {
    $hdcAvailable = Test-Path -LiteralPath $HdcPath -PathType Leaf
    $hdcLocation = $HdcPath
} else {
    $hdcCommand = Get-Command hdc -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $hdcAvailable = $null -ne $hdcCommand
    $hdcLocation = if ($hdcCommand) { $hdcCommand.Source } else { 'Add SDK toolchains to PATH or pass -HdcPath' }
}
if ($Scope -eq 'Device') {
    $checks.Add([pscustomobject]@{ Tool = 'hdc'; Status = $(if ($hdcAvailable) { 'OK' } else { 'MISSING' }); Detail = $hdcLocation })
}
$checks | Format-Table -AutoSize
Write-Output 'Tool discovery only. No device connection, build or test was performed.'
if ($checks | Where-Object { $_.Status -ne 'OK' }) { exit 1 }
exit 0
