#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$CliDirectory,
    [Parameter(Mandatory)][string]$JavaPath,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$schema = Join-Path $repo 'docs/protocol/flow-check-v1.schema.json'
$cli = (Resolve-Path -LiteralPath $CliDirectory).Path
$root = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = (New-Item -ItemType Directory -Path (Join-Path $root 'flows')).FullName
$savedEnv = @{}
foreach ($name in @('MAESTRO_CLI_NO_ANALYTICS', 'MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED', 'MAESTRO_HARMONYOS_HDC',
        'MAESTRO_CHECK_MARKER', 'MAESTRO_HARMONYOS_INTERACTIVE')) {
    $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name)
}
try {
    $env:MAESTRO_HARMONYOS_INTERACTIVE = $null
    $env:MAESTRO_CLI_NO_ANALYTICS = '1'
    $env:MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED = 'true'
    $env:MAESTRO_HARMONYOS_HDC = Join-Path $root 'HdcMarker.exe'
    $env:MAESTRO_CHECK_MARKER = Join-Path $root 'hdc-calls.log'
    $fixture = Join-Path $root 'HdcMarker.cs'
    # A missing executable cannot tell us whether test tried to discover a device.
    # This fixture records every invocation and never talks to a device or HDC.
    @'
using System;
using System.IO;
class HdcMarker {
    static void Main(string[] args) {
        File.AppendAllText(Environment.GetEnvironmentVariable("MAESTRO_CHECK_MARKER"), String.Join(" ", args) + "\n");
        Console.WriteLine("[Empty]");
    }
}
'@ | Set-Content -LiteralPath $fixture -Encoding utf8NoBOM
    & "$env:SystemRoot/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /target:exe ("/out:" + $env:MAESTRO_HARMONYOS_HDC) $fixture
    if ($LASTEXITCODE -ne 0) { throw 'Cannot build the offline HDC marker.' }

    function Invoke-CheckProcess([string]$CaseName, [string[]]$Arguments, [int]$ExpectedExit) {
        $stdout = Join-Path $root "$CaseName.out"
        $stderr = Join-Path $root "$CaseName.err"
        & $JavaPath "-Duser.home=$root" '-Dfile.encoding=UTF-8' --class-path "$cli/lib/*" maestro.cli.AppKt @Arguments > $stdout 2> $stderr
        if ($LASTEXITCODE -ne $ExpectedExit) { throw "Unexpected exit $LASTEXITCODE for $CaseName. See $stdout and $stderr" }
        return Get-Content -Raw -LiteralPath $stdout
    }

    function Confirm-FlowCheck([string]$CaseName, [string]$InputPath, [string]$Status, [string]$Code = '') {
        $expectedExit = @{passed = 0; deferred = 0; blocked = 1; error = 2}[$Status]
        $raw = Invoke-CheckProcess $CaseName @('--platform','harmonyos','harmonyos-check','--format','json','--',$InputPath) $expectedExit
        if (-not (Test-Json -Json $raw -SchemaFile $schema)) { throw "Invalid Flow result for $CaseName" }
        $result = $raw | ConvertFrom-Json
        if ($result.status -cne $Status -or ($Code -and $Code -cnotin $result.diagnostics.code)) { throw "Unexpected diagnostic for $CaseName. $raw" }
        foreach ($item in $result.diagnostics) {
            if (-not [IO.Path]::IsPathFullyQualified($item.file)) { throw "Relative diagnostic path in $CaseName" }
        }
        return $result
    }

    $flow = Join-Path $source 'main.yaml'
    $child = Join-Path $source 'child.yaml'
    $reference = Join-Path $source 'approved.png'
    $capabilities = '{"id":21,"method":"agent.describe","params":{"schemaVersion":2}}' |
        & $JavaPath "-Duser.home=$root" '-Dfile.encoding=UTF-8' --class-path "$cli/lib/*" maestro.cli.AppKt --platform harmonyos harmonyos-bridge 2> "$root/describe.err"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the command declarations from the bridge.' }
    $capabilities | Set-Content -LiteralPath "$root/describe.jsonl" -Encoding utf8NoBOM
    $response = $capabilities | ConvertFrom-Json
    $document = $response.result | ConvertTo-Json -Depth 50 -Compress
    if (-not (Test-Json -Json $document -SchemaFile "$repo/docs/protocol/agent-v2.schema.json")) {
        throw 'The updated capability declarations do not match the Agent v2 protocol.'
    }
    $comparison = @($response.result.data.commands | Where-Object name -CEQ 'assertScreenshot')
    $location = @($response.result.data.commands | Where-Object name -CEQ 'setLocation')
    if ($response.id -ne 21 -or $response.result.schemaVersion -ne 2 -or $comparison.Count -ne 1 -or
        $comparison[0].implementation -cne 'supported' -or ($comparison[0].interfaces -join ',') -cne 'cli' -or
        $location.Count -ne 1 -or $location[0].implementation -cne 'unsupported') {
        throw 'The bridge and the offline checker must agree on the command support level.'
    }
    Copy-Item -LiteralPath "$repo/docs/images/component-collection-button.png" -Destination $reference
    $hash = (Get-FileHash -LiteralPath $reference).Hash
    @'
appId: org.example.offline
---
- tapOn: Login
- runFlow: child.yaml
'@ | Set-Content -LiteralPath $flow -Encoding utf8NoBOM
    @'
appId: org.example.offline
---
- runScript: guard.js
- assertScreenshot: approved
'@ | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    'throw new Error("Inspection evaluated JavaScript");' | Set-Content -LiteralPath "$source/guard.js" -Encoding utf8NoBOM
    $valid = Confirm-FlowCheck 'suite' $source 'passed'
    if ($valid.assets.Count -ne 1 -or $valid.assets[0].path -ne $reference -or $valid.assets[0].kind -cne 'screenshot') {
        throw 'A shared reference must be reported exactly once.'
    }
    if ($hash -cne (Get-FileHash -LiteralPath $reference).Hash) { throw 'Inspection modified the baseline.' }
    $header = @('appId: org.example.offline', '---')
    # 2.14 reports all errors under the referenced file. A broken child must not
    # be counted as a second argument or turn into a generic error on its parent.
    $header + @('- tapOn:', '    txt: Login', '- assertVisible:', '    txet: Next') |
        Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $syntax = Invoke-CheckProcess 'syntax-json' @('check-syntax','--format','json','--',$flow) 1 | ConvertFrom-Json
    $parentResult = @($syntax.files | Where-Object { !$_.referenced })
    $childResult = @($syntax.files | Where-Object referenced)
    if ($syntax.summary.files -ne 1 -or $syntax.summary.filesWithErrors -ne 1 -or $syntax.summary.errors -ne 2 -or
        $syntax.summary.filesNotRead -ne 0 -or $parentResult.Count -ne 1 -or $childResult.Count -ne 1 -or
        $parentResult[0].findings.Count -ne 0 -or $parentResult[0].affectedBy.Count -ne 1 -or
        $parentResult[0].affectedBy[0] -cne $childResult[0].path -or
        [IO.Path]::GetFileName($childResult[0].path) -cne 'child.yaml' -or
        ($childResult[0].findings.line -join ',') -cne '4,6' -or
        ($childResult[0].findings.code -join ',') -cne 'unknown-property,unknown-property') {
        throw 'Expected two syntax errors with source locations in the referenced child.'
    }
    # Both parents fail once. An explicitly missing input is an execution error, not a third failed case.
    $second = Join-Path $source 'another 入口.yaml'
    $header + '- runFlow: child.yaml' | Set-Content -LiteralPath $second -Encoding utf8NoBOM
    $batch = Join-Path $repo 'scripts/check-flow-syntax.mjs'
    $xml = Join-Path $root 'batch.xml'
    & node $batch --cli-dir $cli --junit $xml '--' $flow $second $flow > "$root/batch.out" 2> "$root/batch.err"
    if ($LASTEXITCODE -ne 1) { throw 'Both inputs must fail syntax validation.' }
    $suite = ([xml](Get-Content -LiteralPath $xml -Raw)).testsuite
    if ($suite.tests -ne 2 -or $suite.failures -ne 2 -or $suite.errors -ne 0 -or $suite.testcase.Count -ne 2) {
        throw 'Unexpected batch JUnit counters.'
    }
    foreach ($case in $suite.testcase) {
        if ($case.failure.InnerText -notmatch 'child.yaml:4:5' -or $case.failure.InnerText -notmatch 'child.yaml:6:5') {
            throw 'Both entries must point to the actual child source lines.'
        }
    }
    $before = (Get-FileHash -LiteralPath $xml).Hash
    & node $batch --cli-dir $cli --junit $xml '--' $second > "$root/existing.out" 2> "$root/existing.err"
    if ($LASTEXITCODE -ne 2 -or $before -cne (Get-FileHash -LiteralPath $xml).Hash) { throw 'Existing report was not preserved.' }
    $missing = Join-Path $root 'read-error.xml'
    & node $batch --cli-dir $cli --junit $missing '--' $flow $second "$root/missing.yml" > "$root/read-error.out" 2> "$root/read-error.err"
    if ($LASTEXITCODE -ne 2) { throw 'Expected a missing input error.' }
    $suite = ([xml](Get-Content -LiteralPath $missing -Raw)).testsuite
    if ($suite.tests -ne 3 -or $suite.failures -ne 2 -or $suite.errors -ne 1 -or $suite.testcase[2].error.type -cne 'Maestro.Input') {
        throw 'Missing input must be separate from shared child failures.'
    }
    Remove-Item -LiteralPath $second
    '- launchApp' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $null = Invoke-CheckProcess 'fragment' @('check-syntax','--fragment','--',$child) 0
    $null = Invoke-CheckProcess 'fragment-as-flow' @('check-syntax','--',$child) 1
    # A Windows JDK can expand an unquoted, unencodable filename to a valid sibling.
    # Keep the argument relative so an unrelated space in a checkout path cannot hide it.
    $siblings = (New-Item -ItemType Directory -Path (Join-Path $root 'siblings')).FullName
    $header + '- assertVisble: Login' | Set-Content -LiteralPath "$siblings/demo💡.yaml" -Encoding utf8NoBOM
    $header + '- back' | Set-Content -LiteralPath "$siblings/demo01.yaml" -Encoding utf8NoBOM
    Push-Location -LiteralPath $siblings
    try {
        $unicode = Confirm-FlowCheck 'unicode-target' 'demo💡.yaml' 'blocked' 'FLOW_SYNTAX'
        if ($unicode.diagnostics[0].file -cne (Join-Path $siblings 'demo💡.yaml')) { throw 'The CLI selected a different Flow.' }
        $null = Invoke-CheckProcess 'unicode-before-device' @('--platform','harmonyos','test','--','demo💡.yaml') 1
    } finally { Pop-Location }

    $header + '- assertScreenshot: ${BASELINE}' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $null = Confirm-FlowCheck 'dynamic' $flow 'deferred' 'DYNAMIC_REFERENCE'
    $header + '- assertVisble: Login' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $typo = Confirm-FlowCheck 'typo' $flow 'blocked' 'FLOW_SYNTAX'
    if ($typo.diagnostics[0].file -ne $child -or $typo.diagnostics[0].line -ne 3) { throw 'Syntax error lost its source file.' }
    $header + '- assertVisible: {text: Login, index: nope}' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $null = Confirm-FlowCheck 'numeric' $flow 'blocked' 'INVALID_NUMERIC_FIELD'
    $null = Invoke-CheckProcess 'numeric-before-device' @('--platform','harmonyos','test',$flow) 1
    # The root would tap Login before reaching the child. Fixed driver errors in that
    # child must prevent dispatch and retain their individual source locations.
    $header + @(
        '- launchApp: {arguments: {order: -1}}'
        '- eraseText: 10001'
        '- swipe: {direction: DOWN, duration: 0}'
        '- swipe: {start: "100,100", end: "100,100"}'
    ) | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $driver = Confirm-FlowCheck 'driver-arguments' $flow 'blocked' 'INVALID_ARGUMENT'
    $invalidLines = @($driver.diagnostics | Where-Object {
        $_.code -ceq 'INVALID_ARGUMENT' -and $_.file -eq $child -and $_.severity -ceq 'error'
    } | Select-Object -ExpandProperty line | Sort-Object -Unique)
    if (($invalidLines -join ',') -cne '3,4,5,6') { throw 'Driver argument checks lost one or more child locations.' }
    $null = Invoke-CheckProcess 'driver-arguments-before-device' @('--platform','harmonyos','test',$flow) 1
    $header + '- takeScreenshot: reports/' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $null = Confirm-FlowCheck 'output-path' $flow 'blocked' 'INVALID_OUTPUT_PATH'
    [IO.File]::WriteAllBytes("$source/partial.png", [IO.File]::ReadAllBytes($reference)[0..47])
    $header + '- assertScreenshot: partial' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $null = Confirm-FlowCheck 'truncated' $flow 'blocked' 'INVALID_SCREENSHOT'
    $header + '- setLocation: { latitude: 31, longitude: 121 }' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $null = Confirm-FlowCheck 'unsupported' $flow 'blocked' 'UNSUPPORTED_COMMAND'
    $null = Invoke-CheckProcess 'unsupported-before-device' @('--platform','harmonyos','test',$flow) 1
    $header + '- assertScreenshot: missing' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $missing = Confirm-FlowCheck 'missing' $flow 'blocked' 'MISSING_SCREENSHOT'
    $problem = $missing.diagnostics | Where-Object code -CEQ 'MISSING_SCREENSHOT' | Select-Object -First 1
    if ($problem.file -ne $child -or $problem.line -ne 3) { throw 'The diagnostic should identify line 3 of the child Flow.' }
    $null = Invoke-CheckProcess 'syntax-only' @('check-syntax','--',$child) 0
    $null = Invoke-CheckProcess 'early-stop' @('--platform','harmonyos','test',$flow) 1
    $env:MAESTRO_HARMONYOS_INTERACTIVE = '1'
    $null = Invoke-CheckProcess 'agent-stop' @('--platform','harmonyos','--device','host-only','test','--harmonyos-agent-output',"$root/agent",$flow) 1
    $env:MAESTRO_HARMONYOS_INTERACTIVE = $null
    if (Test-Path -LiteralPath $env:MAESTRO_CHECK_MARKER) { throw 'Invalid or offline Flow reached HDC.' }
    $receipts = @(Get-ChildItem -LiteralPath "$root/agent" -File -Recurse -Filter 'result.json')
    if ($receipts.Count -ne 1) { throw 'Expected one final Agent result before device discovery.' }
    $rawReceipt = Get-Content -LiteralPath $receipts[0].FullName -Raw
    if (-not (Test-Json -Json $rawReceipt -SchemaFile "$repo/docs/protocol/agent-v1.schema.json")) {
        throw 'An offline rejection must preserve the original Agent result schema.'
    }
    $receipt = ($rawReceipt | ConvertFrom-Json).data
    if ($receipt.status -cne 'blocked' -or $receipt.effects -cne 'none' -or $receipt.cleanup.state -cne 'complete' -or
        $receipt.error.code -cne 'MISSING_SCREENSHOT') { throw 'Unexpected terminal result for the blocked Agent attempt.' }
    $marker = Join-Path "$root/agent" $receipt.attemptId
    if ($receipt.deviceId -cne 'host-only' -or $null -ne $receipt.startedAt -or
        (Get-Content -LiteralPath "$marker.not-started" -Raw) -cne $receipt.attemptId -or
        (Test-Path -LiteralPath "$marker.released")) { throw 'A rejected input must not claim that a session was released.' }

    # Positive control. An accepted test must reach the marker, which returns no devices.
    $header + '- assertVisible: Login' | Set-Content -LiteralPath $child -Encoding utf8NoBOM
    $null = Invoke-CheckProcess 'device-control' @('--platform','harmonyos','test',$flow) 1
    if (-not (Test-Path -LiteralPath $env:MAESTRO_CHECK_MARKER) -or
        (Get-Content -LiteralPath $env:MAESTRO_CHECK_MARKER -Raw) -notmatch 'list targets') {
        throw 'The positive control did not detect HDC discovery.'
    }
    Write-Output 'Offline Flow contract, child diagnostics, dependency discovery and dispatch guard passed.'
} finally {
    # Preserve the difference between an absent setting and a present empty string.
    foreach ($item in $savedEnv.GetEnumerator()) { Set-Item -LiteralPath "Env:$($item.Key)" -Value $item.Value }
}
# The final positive control deliberately returns 1 when its fixture finds no device.
# Do not leak that expected code to callers invoking this script with &.
exit 0
