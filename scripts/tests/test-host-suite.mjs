import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { groupsFor, nodeVersionAllowed, tapCounts, acceptableStep, externalTemp, plans, runStep, preflight, platformExclusionsFor, scriptDistributions } from '../host-suite/suite.mjs';

test('default scope covers explicit host groups without opting in to an editor', () => {
  assert.deepEqual(groupsFor(), ['Jvm', 'Agent', 'Recovery', 'Scripts', 'Schemas', 'VSCode']);
  assert.deepEqual(groupsFor(['Recovery', 'Recovery', 'Agent']), ['Recovery', 'Agent']);
  for (const input of [[], ['Unknown'], ['All', 'Agent']]) assert.throws(() => groupsFor(input));
});
test('complete toolchain checks Node minimum and rejects malformed versions', () => {
  for (const version of ['22.12.0', 'v24.14.0', '23.0.0']) assert.equal(nodeVersionAllowed(version), true);
  for (const version of ['20.20.0', '22.11.9', '22.x', '999']) assert.equal(nodeVersionAllowed(version), false);
});
test('Windows excludes only declared Linux and macOS filesystem cases without accepting runtime skips', async () => {
  const exclusions = platformExclusionsFor(['Jvm'], 'win32');
  assert.equal(exclusions.length, 4);
  assert.equal(exclusions[0].className, 'maestro.harmonyos.driver.Mp4RecordingValidatorTest');
  assert.equal(exclusions[0].methodName, 'rejects symlinks even when their target is a valid recording');
  assert.equal(exclusions[1].methodName, 'takeScreenshot keeps a backslash in the file name instead of inventing a folder');
  assert.equal(exclusions[2].methodName, 'HarmonyOS comparison never follows a symlinked artifact folder');
  assert.equal(exclusions[3].methodName, 'allocateCommandOutput treats a backslash as a file-name character, not an escape');
  for (const exclusion of exclusions) {
    assert.equal(exclusion.status, 'not_executed'); assert.equal(exclusion.countedAsPassed, false);
    assert.match(exclusion.reason, /EnabledOnOs/);
  }
  assert.deepEqual(platformExclusionsFor(['Jvm'], 'linux'), []);
  assert.deepEqual(platformExclusionsFor(['Agent'], 'win32'), []);
  const init = await fs.readFile('scripts/gradle/host-test-rerun.init.gradle', 'utf8');
  assert.match(init, /startsWith\('Windows'\)/);
  const filters = [...init.matchAll(/excludeTestsMatching\('([^']+)'\)/g)].map(match => match[1]);
  assert.deepEqual(filters, exclusions.map(entry => entry.className + '.' + entry.methodName));
  const verifier = await fs.readFile('scripts/ci/verify-core-tests.ps1', 'utf8');
  for (const entry of exclusions) assert.ok(verifier.includes(entry.className + '::' + entry.methodName + '()'));
  assert.equal(acceptableStep(0, tapCounts(tap({ pass: 2, skipped: 1 }))), false);
});
const tap = (overrides = {}) => Object.entries({ tests: 3, pass: 3, fail: 0, cancelled: 0, skipped: 0, todo: 0, ...overrides }).map(([k, v]) => '# ' + k + ' ' + v).join('\n') + '\n';
test('zero tests, silent skips, cancellation and missing summaries cannot pass', () => {
  assert.equal(acceptableStep(0, tapCounts(tap())), true);
  assert.equal(acceptableStep(0, tapCounts(tap({ pass: 2, skipped: 1 }))), false);
  assert.equal(acceptableStep(0, tapCounts(tap({ pass: 2, cancelled: 1 }))), false);
  assert.equal(acceptableStep(1, tapCounts(tap())), false);
  assert.throws(() => tapCounts(tap({ tests: 0, pass: 0 })));
  assert.throws(() => tapCounts(tap() + '# tests 3\n'));
  assert.throws(() => tapCounts('ok 1 - empty summary'));
});
test('a clean editor build stages the shared evidence reader before running tests', async () => {
  for (const group of ['VSCode', 'ExtensionHost']) {
    const plan = await plans({ groups: [group], project: '.', extension: 'extension', node: 'node', tsc: 'tsc' }, 'output');
    assert.equal(plan[0].args[0], 'tsc');
    assert.equal(path.basename(plan[1].args[0]), 'copy-evidence-exporter.mjs');
    assert.ok(['vscode-unit', 'extension-host'].includes(plan[2].id));
  }
});
test('CI fixture state must be outside the checkout, including mixed-case paths', () => {
  const project = path.resolve('fixture-checkout');
  assert.throws(() => externalTemp(project, project));
  assert.throws(() => externalTemp(project, path.join(project, 'state')));
  assert.throws(() => externalTemp(project, path.join(project.toUpperCase(), 'state')));
  assert.equal(externalTemp(project, path.resolve('fixture-checkout-sibling')), path.resolve('fixture-checkout-sibling'));
});
test('Scripts checks the local parser and keeps the requested shard CLI even as a standalone group', async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'scripts-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const local = path.join(dir, '.upstream/maestro/maestro-cli/build/install/maestro');
  const other = path.join(dir, 'selected');
  async function jars(dest) {
    await fs.mkdir(path.join(dest, 'lib'), { recursive: true });
    for (const name of ['maestro-client', 'maestro-cli']) await fs.writeFile(path.join(dest, 'lib', name + '.jar'), '');
  }
  await jars(other);
  await assert.rejects(scriptDistributions(dir, other), /:maestro-cli:installDist/);
  await jars(local);
  assert.deepEqual(await scriptDistributions(dir), { staticCli: local, cli: local });
  assert.deepEqual(await scriptDistributions(dir, other), { staticCli: local, cli: other });
  const command = path.join(other, 'lib', 'maestro-cli.jar');
  await fs.rename(command, path.join(other, 'lib', 'maestro-cli-sources.jar'));
  await assert.rejects(scriptDistributions(dir, other), /CliDirectory.+maestro-cli/);
  await fs.writeFile(path.join(other, 'lib', 'maestro-cli-2.14.0.jar'), '');
  assert.equal((await scriptDistributions(dir, other)).cli, other);
  await fs.writeFile(command, '');
  await assert.rejects(scriptDistributions(dir, other), /CliDirectory.+maestro-cli/);
  await fs.unlink(command);
  await fs.unlink(path.join(other, 'lib', 'maestro-client.jar'));
  await assert.rejects(scriptDistributions(dir, other), /CliDirectory.+maestro-client/);
});

test('required Java and distribution are checked before tests can silently skip', { skip: process.platform !== 'win32' }, async () => {
  const powershell = process.env.CI_TEST_POWERSHELL ?? execFileSync('where.exe', ['pwsh.exe'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0];
  await assert.rejects(preflight({ project: process.cwd(), powershell, groups: ['Recovery'] }), /JavaHome/);
});
test('schema plan requires actual producer and blocked CLI evidence, JVM includes session tests', async () => {
  const config = { project: process.cwd(), groups: ['Jvm', 'Schemas'], java: 'java-fixture', cli: 'cli-fixture',
    bash: 'bash-fixture', powershell: 'powershell-fixture', upstream: 'upstream-fixture', gradle: 'gradle-fixture', simulatorCache: 'cache-fixture' };
  const plan = await plans(config, path.resolve('output-fixture'));
  const [standalone, full] = plan;
  assert.equal(standalone.id, 'standalone-test-classes');
  assert.ok(standalone.args.includes(path.join(config.project, 'host-tests')));
  assert.ok(standalone.args.includes('testClasses') && standalone.args.includes('--offline'));
  assert.equal(full.id, 'jvm');
  assert.ok(full.args.includes('maestro.cli.session.*'));
  assert.ok(full.args.includes('*ScreenRecordingOutputTest'));
  assert.ok(full.args.includes('*ArtifactsGeneratorTest'));
  assert.ok(full.args.includes('*OrchestraListenerDispatchTest'));
  assert.ok(full.args.includes('maestro.orchestra.AssertScreenshotMatchTest'));
  assert.ok(full.args.includes('maestro.orchestra.debug.ArtifactCollectorTest'));
  assert.ok(full.args.includes('maestro.orchestra.workspace.*'));
  assert.ok(full.args.includes('maestro.cli.command.TestCommandTest'));
  assert.ok(full.args.includes('maestro.cli.command.CheckSyntaxCommandTest'));
  const check = plan.find(step => step.id === 'test-flow-check');
  assert.ok(check.args.includes('cli-fixture') && check.args.includes('java-fixture'));
  assert.ok(full.args.some(arg => arg.endsWith('host-test-rerun.init.gradle')));
  assert.equal(full.timeoutMs, 1800000);
  assert.equal(plan.find(step => step.id === 'schema-producer').timeoutMs, 600000);
  assert.ok(full.args.includes('--offline'));
  const blocked = plan.find(step => step.id === 'schema-blocked');
  assert.equal(blocked.expectedExitCode, 1); assert.ok(blocked.args.includes('android'));
  assert.ok(plan.at(-1).args.includes('-RequireProductionEvidence'));
  assert.ok(plan.every(step => !step.args.includes('devices') && !step.args.includes('list-devices')));
});
test('step execution preserves logs, real exit codes and skipped counts', async t => {
  const parent = path.resolve('artifacts/host-suite-tests'); await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  t.after(async () => { assert.equal(path.dirname(root), parent); await fs.rm(root, { recursive: true, force: true }); });
  const source = path.join(root, 'fixture.mjs');
  await fs.writeFile(source, 'process.stdout.write(process.env.FIXTURE_TAP); process.stderr.write("fixture diagnostics"); process.exitCode=Number(process.env.FIXTURE_EXIT);');
  const step = { group: 'Agent', id: 'pass', executable: process.execPath, args: [source], cwd: root, kind: 'tap' };
  const passed = await runStep(step, root, { ...process.env, FIXTURE_TAP: tap(), FIXTURE_EXIT: '0' });
  assert.equal(passed.status, 'passed'); assert.equal(passed.counts.tests, 3);
  assert.equal(await fs.readFile(passed.stderrPath, 'utf8'), 'fixture diagnostics');
  const skipped = await runStep({ ...step, id: 'skip' }, root, { ...process.env, FIXTURE_TAP: tap({ pass: 2, skipped: 1 }), FIXTURE_EXIT: '0' });
  assert.equal(skipped.status, 'failed'); assert.equal(skipped.exitCode, 0); assert.equal(skipped.counts.skipped, 1);
  const failed = await runStep({ ...step, id: 'fail' }, root, { ...process.env, FIXTURE_TAP: tap(), FIXTURE_EXIT: '42' });
  assert.equal(failed.status, 'failed'); assert.equal(failed.exitCode, 42);
  const psSkip = await runStep({ ...step, id: 'ps-skip', kind: 'powershell' }, root,
    { ...process.env, FIXTURE_TAP: 'PASS: 10 CI behavior checks; skipped=1.', FIXTURE_EXIT: '0' });
  assert.equal(psSkip.status, 'failed'); assert.match(psSkip.error, /PowerShell checks were skipped/);
  await assert.rejects(runStep(step, root, process.env), /EEXIST/);
});
async function fixtureDirectory(t) {
  const parent = path.resolve('artifacts/host-suite-tests'); await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  t.after(async () => { assert.equal(path.dirname(root), parent); await fs.rm(root, { recursive: true, force: true }); });
  return root;
}
test('timeout stops only the spawned fixture tree and records the observed exit', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixtureDirectory(t);
  const source = path.join(root, 'timeout.mjs');
  await fs.writeFile(source, `import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 10000)'], { stdio: 'ignore', windowsHide: true });
console.log(JSON.stringify({ pid: process.pid, childPid: child.pid }));
setTimeout(() => process.exit(0), 10000);`);
  const result = await runStep({ group: 'Scripts', id: 'timeout', executable: process.execPath, args: [source], cwd: root, kind: 'command', timeoutMs: 800 }, root, process.env);
  assert.equal(result.status, 'failed'); assert.equal(result.timedOut, true);
  assert.equal(result.processExitObserved, true); assert.equal(result.terminationError, null);
  assert.ok(Date.parse(result.finishedAt) - Date.parse(result.startedAt) < 8000);
  const spawned = JSON.parse(await fs.readFile(result.stdoutPath, 'utf8'));
  for (const pid of [spawned.pid, spawned.childPid]) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
test('JUnit counts must come from fresh reports, never from an earlier run', async t => {
  const root = await fixtureDirectory(t), reports = path.join(root, 'reports'); await fs.mkdir(reports);
  const report = path.join(reports, 'TEST-fixture.xml');
  const xml = '<testsuite name="fixture" tests="2" failures="0" errors="0" skipped="0"></testsuite>';
  await fs.writeFile(report, xml); await fs.utimes(report, new Date(0), new Date(0));
  const step = { group: 'Jvm', id: 'stale', executable: process.execPath, args: ['-e', 'process.exit(0)'], cwd: root, kind: 'junit', reports: [reports] };
  const stale = await runStep(step, root, process.env);
  assert.equal(stale.status, 'failed'); assert.match(stale.error, /Stale JUnit report/);
  const fresh = await runStep({ ...step, id: 'fresh', args: ['-e', 'require("fs").writeFileSync(process.argv[1], process.argv[2])', report, xml] }, root, process.env);
  assert.equal(fresh.status, 'passed'); assert.equal(fresh.counts.tests, 2);
});
test('failed JVM commands retain fresh failure and skip counts without counting missing or stale modules', async t => {
  const root = await fixtureDirectory(t), reports = path.join(root, 'reports'), oldReports = path.join(root, 'old');
  await fs.mkdir(reports); await fs.mkdir(oldReports);
  const report = path.join(reports, 'TEST-failed.xml'), oldReport = path.join(oldReports, 'TEST-old.xml');
  const xml = '<testsuite name="fixture" tests="3" failures="1" errors="0" skipped="1"></testsuite>';
  await fs.writeFile(oldReport, xml); await fs.utimes(oldReport, new Date(0), new Date(0));
  const result = await runStep({ group: 'Jvm', id: 'failed-reports', executable: process.execPath,
    args: ['-e', 'require("fs").writeFileSync(process.argv[1], process.argv[2]); process.exit(1)', report, xml],
    cwd: root, kind: 'junit', reports: [path.join(root, 'missing'), oldReports, reports] }, root, process.env);
  assert.equal(result.status, 'failed'); assert.equal(result.exitCode, 1);
  assert.deepEqual(result.counts, { tests: 3, pass: 1, fail: 1, skipped: 1, cancelled: 0, todo: 0 });
  assert.equal(result.countsComplete, false); assert.equal(result.reportErrors.length, 2);
  assert.match(result.error, /Incomplete JUnit reports/); assert.match(result.error, /Stale JUnit report/);
});
test('PowerShell wrapper preserves spaced paths and records preflight refusal before any test', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixtureDirectory(t), output = path.join(root, 'output with spaces');
  const powershell = process.env.CI_TEST_POWERSHELL ?? execFileSync('where.exe', ['pwsh.exe'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0];
  const result = spawnSync(powershell, ['-NoProfile', '-File', path.resolve('scripts/test-host-suite.ps1'), '-Group', 'Recovery',
    '-NodePath', process.execPath, '-JavaHome', path.join(root, 'missing JDK'), '-OutputDirectory', output, '-CheckOnly'],
  { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  assert.equal(result.error, undefined); assert.equal(result.status, 1, result.stdout + result.stderr);
  const summary = JSON.parse(await fs.readFile(path.join(output, 'summary.json'), 'utf8'));
  assert.equal(summary.status, 'failed'); assert.equal(summary.steps.length, 0);
  assert.equal(summary.deviceCommands, false); assert.match(summary.error, /missing JDK/);
});
