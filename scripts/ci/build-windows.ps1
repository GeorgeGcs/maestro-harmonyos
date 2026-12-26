#Requires -Version 7.0
[CmdletBinding()]
param([ValidateNotNullOrEmpty()][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$upstream = Join-Path $root '.upstream/maestro'
$extension = Join-Path $root 'packages/vscode'
if ($PSBoundParameters.ContainsKey('OutputDirectory')) {
    $output = [IO.Path]::GetFullPath($OutputDirectory, $root)
    if (Test-Path -LiteralPath $output) { throw 'OutputDirectory already exists. Choose a fresh directory to preserve the previous build.' }
} else {
    $output = Join-Path $root 'artifacts/ci-host'
    if (Test-Path -LiteralPath $output) { $output += '-' + [guid]::NewGuid().ToString('N') }
}
$null = New-Item -ItemType Directory -Path $output
Write-Output ('CI build output: ' + $output)

function Invoke-BuildStep {
    param([string]$Name, [scriptblock]$Action)
    $report.step = $Name
    $global:LASTEXITCODE = 0
    try { & $Action 2>&1 | Tee-Object -FilePath (Join-Path $output "$Name.log") | Out-Host }
    catch { throw "$Name failed. $($_.Exception.Message)" }
    if ($LASTEXITCODE -ne 0) { throw "$Name failed with exit code $LASTEXITCODE." }
    $report.step = $null
}

$report = [ordered]@{ commit = $null; status = 'running'; startedAt = [DateTime]::UtcNow.ToString('o'); stage = 'preflight'; step = $null }
try {
    if (!$IsWindows) { throw 'The current Maestro host tests require Windows.' }
    $report.commit = (& git -C $root rev-parse HEAD)
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the source commit.' }
    if (!$env:JAVA_HOME -or !(Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin/javac.exe'))) {
        throw 'Set JAVA_HOME to a complete JDK 17.'
    }
    $java = Join-Path $env:JAVA_HOME 'bin/java.exe'
    $javaVersion = (& $java -version 2>&1 | ForEach-Object ToString) -join "`n"
    if ($LASTEXITCODE -ne 0 -or $javaVersion -notmatch '(?m)^(?:openjdk|java) version "17(?:[.+-][0-9A-Za-z.+-]+)?"') { throw 'The build requires JDK 17.' }
    $report.java = $javaVersion
    $report.node = (& node --version)
    if ($LASTEXITCODE -ne 0 -or [version]($report.node.TrimStart('v')) -lt [version]'22.12') { throw 'The build requires Node.js 22.12 or later.' }
    $report.upstreamCommit = (Get-Content -LiteralPath (Join-Path $root 'upstream.lock.json') -Raw | ConvertFrom-Json).commit
    $report.patchSha256 = (Get-FileHash -LiteralPath (Join-Path $root 'patches/maestro/0001-harmonyos-host.patch')).Hash.ToLowerInvariant()
    $env:MAESTRO_CLI_NO_ANALYTICS = '1'
    $env:MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED = 'true'
    $gitCommand = Get-Command git.exe -CommandType Application | Select-Object -First 1
    $gitRoot = Split-Path (Split-Path $gitCommand.Source)
    $bash = Join-Path $gitRoot 'bin/bash.exe'
    if (!(Test-Path -LiteralPath $bash -PathType Leaf)) { throw 'Git Bash is required for real-shell recovery tests.' }
    $env:MAESTRO_TEST_POSIX_SHELL = $bash
    $report.bash = $bash
    Write-Output ('Core test shell: ' + $bash)

    $report.stage = 'source'
    # Fail an upstream transfer that stops making progress instead of losing the job budget.
    if (!$env:GIT_HTTP_LOW_SPEED_LIMIT) { $env:GIT_HTTP_LOW_SPEED_LIMIT = '1' }
    if (!$env:GIT_HTTP_LOW_SPEED_TIME) { $env:GIT_HTTP_LOW_SPEED_TIME = '60' }
    Invoke-BuildStep prepare { & (Join-Path $root 'scripts/prepare-upstream.ps1') }
    $report.stage = 'source-fork'
    $fork = Get-Content -LiteralPath (Join-Path $root 'source-fork.lock.json') -Raw | ConvertFrom-Json
    Invoke-BuildStep source-fork-tests {
        & node --test (Join-Path $root 'scripts/tests/source-fork.test.mjs') (Join-Path $root 'scripts/tests/test-core-results.mjs')
    }
    Invoke-BuildStep source-fork {
        & git -C $upstream fetch --no-tags --depth 1 $fork.repository $fork.commit
        if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the pinned source fork.' }
        & node (Join-Path $root 'scripts/verify-source-fork.mjs') --repository $upstream --output (Join-Path $output 'source-fork.json')
    }
    $report.stage = 'host-tests'
    Invoke-BuildStep host-tests { & (Join-Path $root 'scripts/test-host.ps1') }
    Invoke-BuildStep arkweb-hit-tests { & node --test (Join-Path $upstream 'maestro-client/src/test/js/arkweb-tap-hit.test.cjs') }
    $report.stage = 'driver-orchestration-tests'
    Invoke-BuildStep driver-orchestration-tests { & (Join-Path $root 'scripts/test-host.ps1') -FullUpstream -Orchestration }
    Invoke-BuildStep core-test-results {
        & (Join-Path $root 'scripts/ci/verify-core-tests.ps1') -UpstreamDirectory $upstream -Output (Join-Path $output 'core-test-results.json')
    }
    $report.stage = 'flow-cli-tests'
    $env:GRADLE_USER_HOME = Join-Path $root '.gradle-user-home'
    Invoke-BuildStep flow-cli-tests {
        & (Join-Path $upstream 'gradlew.bat') -p $upstream --no-daemon --console=plain `
            :maestro-test:test --tests 'maestro.harmonyos.*' `
            :maestro-cli:test --tests 'maestro.cli.harmonyos.*' --tests 'maestro.cli.session.*' `
            --tests 'maestro.cli.command.TestCommandTest' --tests 'maestro.cli.command.CheckSyntaxCommandTest'
    }
    $report.stage = 'cli'
    $env:GRADLE_USER_HOME = Join-Path $root '.gradle-user-home'
    Invoke-BuildStep build-cli { & (Join-Path $upstream 'gradlew.bat') -p $upstream :maestro-cli:installDist --no-daemon --console=plain }
    $cli = Join-Path $upstream 'maestro-cli/build/install/maestro'
    Invoke-BuildStep cli-version { & (Join-Path $cli 'bin/maestro.bat') --version }
    $report.stage = 'flow-examples'
    Invoke-BuildStep flow-examples {
        $examples = @(git -C $root -c core.quotepath=false ls-files -- 'examples/*.yaml' 'examples/*.yml')
        if ($LASTEXITCODE -ne 0 -or $examples.Count -eq 0) { throw 'Cannot enumerate tracked Flow examples.' }
        $inputs = @($examples | ForEach-Object { Join-Path $root $_ })
        & node (Join-Path $root 'scripts/check-flow-syntax.mjs') --cli-dir $cli --junit (Join-Path $output 'flow-syntax.xml') '--' @inputs
    }
    $report.stage = 'cli'
    Invoke-BuildStep hap-preparation { & (Join-Path $root 'scripts/tests/test-hap-preparation.ps1') -CliDir $cli }
    $report.stage = 'script-agent-tests'
    $testState = Join-Path ([IO.Path]::GetTempPath()) ("maestro-script-tests-" + [guid]::NewGuid().ToString('N'))
    Invoke-BuildStep script-agent-tests {
        & (Join-Path $root 'scripts/test-host-suite.ps1') -Group Agent,Scripts,Schemas -JavaHome $env:JAVA_HOME `
            -BashPath $bash -CliDirectory $cli -TestTempDirectory $testState -OutputDirectory (Join-Path $output 'script-tests')
    }
    $report.stage = 'cli'
    Invoke-BuildStep build-snapshot { & node (Join-Path $root 'scripts/ci/snapshot-build.mjs') (Join-Path $output 'build-observed.json') $root }

    $report.stage = 'extension'
    Invoke-BuildStep extension-schema { & node (Join-Path $root 'scripts/export-flow-command-schema.mjs') --check --cli-directory $cli }
    Push-Location -LiteralPath $extension
    try {
        Invoke-BuildStep npm-ci { & npm.cmd ci --ignore-scripts }
        Invoke-BuildStep extension-tests { & npm.cmd test }
        Invoke-BuildStep package-extension { & (Join-Path $extension 'node_modules/.bin/vsce.cmd') package --out $output }
    } finally { Pop-Location }
    $vsix = @(Get-ChildItem -LiteralPath $output -Filter '*.vsix' -File)
    if ($vsix.Count -ne 1) { throw 'Expected one VSIX in the fresh extension build.' }
    Invoke-BuildStep extension-release-tests {
        $previous = $env:MAESTRO_TEST_FLOW_CHECK
        try {
            $env:MAESTRO_TEST_FLOW_CHECK = '1'
            & (Join-Path $root 'scripts/ci/test-extension-package.ps1') -VsixPath $vsix[0].FullName -CliDirectory $cli
        } finally { $env:MAESTRO_TEST_FLOW_CHECK = $previous }
    }
    $report.stage = 'package'
    $cliArchive = Join-Path $output 'maestro-harmonyos-cli.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($cli, $cliArchive)
    $checksums = foreach ($file in @($cliArchive, $vsix[0].FullName)) {
        '{0}  {1}' -f (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant(), (Split-Path -Leaf $file)
    }
    Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS') -Value $checksums -Encoding utf8NoBOM
    $report.status = 'passed'
} catch {
    $report.status = 'failed'
    $report.error = $_.Exception.Message
    throw
} finally {
    try {
        foreach ($module in @('host-tests', '.upstream/maestro/maestro-client', '.upstream/maestro/maestro-orchestra',
                '.upstream/maestro/maestro-test', '.upstream/maestro/maestro-cli')) {
            $testResults = Join-Path $root "$module/build/test-results/test"
            if (Test-Path -LiteralPath $testResults) {
                $moduleName = Split-Path -Leaf $module
                $junit = [IO.Directory]::CreateDirectory((Join-Path $output "junit/$moduleName"))
                Get-ChildItem -LiteralPath $testResults -Filter 'TEST-*.xml' -File | Copy-Item -Destination $junit.FullName
            }
        }
    } catch {
        $report.junitArchiveError = $_.Exception.Message
        if ($report.status -eq 'passed') {
            $report.status = 'failed'
            $report.stage = 'junit-archive'
            $report.error = $report.junitArchiveError
            throw
        }
        Write-Warning ('JUnit archive failed: ' + $report.junitArchiveError)
    } finally {
        $report.finishedAt = [DateTime]::UtcNow.ToString('o')
        $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $output 'host-job.json') -Encoding utf8NoBOM
    }
}
