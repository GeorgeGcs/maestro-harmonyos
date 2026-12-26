import { test, TestContext } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { InteractiveRun } from '../src/interactive-run';
const processes = require('node:child_process') as typeof import('node:child_process');

test('stop during CLI initialization writes the cooperative request before readiness', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-stop-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const run = new InteractiveRun({ root: dir, tools: { javaPath: '', hdcPath: '', cliDirectory: '' },
    connection: { deviceId: 'phone', appId: 'sample', artifactsDir: dir }, input: {} }, () => {}, () => {}, () => false);
  run.attempt = { agent: dir, attemptDir: dir, artifactsDir: dir, attemptId: 'pending' };
  run.status = '正在执行';
  await run.stop();
  assert.equal(run.status, '正在停止');
  assert.equal(await fs.readFile(path.join(dir, 'pending.stop'), 'utf8'), '');
  assert.equal(run.releaseConfirmed, false);
  run.status = '结果未确认';
});

async function startupFixture(t: TestContext, javaName: string) {
  const parent = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'maestro-startup-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(dir)), parent);
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(dir, 'lib'));
  await fs.writeFile(path.join(dir, 'lib', 'fixture.jar'), '');
  const flowPath = path.join(dir, 'fixture.yaml');
  await fs.writeFile(flowPath, 'appId: sample\n---\n- back\n');
  return new InteractiveRun({ root: dir, tools: { javaPath: path.join(dir, javaName), hdcPath: '', cliDirectory: dir },
    connection: { deviceId: 'fixture', appId: 'sample', artifactsDir: dir },
    input: { flowPath } }, () => {}, () => {}, () => false);
}

test('validates the current editor state before spawning the playback process', async t => {
  const run = await startupFixture(t, 'unused-java.exe');
  let checked = false;
  await run.execute(async () => {
    checked = true;
    throw new Error('子 Flow 有未保存的修改');
  });
  assert.equal(checked, true);
  assert.equal(run.status, '失败');
  assert.equal(run.failureReason, '子 Flow 有未保存的修改');
  assert.equal(run.releaseConfirmed, true);
  assert.equal(run.attempt, undefined);
});

test('an exited playback process still needs a cleanup receipt before rerun', async t => {
  const run = await startupFixture(t, 'fixture-java.exe');
  t.mock.method(processes, 'spawn', () => {
    const child = Object.assign(new EventEmitter(), { pid: 12345, stdout: new PassThrough(), stderr: new PassThrough() });
    setImmediate(() => child.emit('close', 0, null));
    return child;
  });
  await run.execute();
  assert.equal(run.status, '结果未确认');
  assert.equal(run.releaseConfirmed, false);
  assert.ok(run.attempt);
});

test('a ready CLI that never acknowledges stop exits the panel wait without proving device release', { timeout: 10_000 }, async t => {
  const run = await startupFixture(t, 'fixture-java.exe');
  let notifySpawn!: () => void;
  const spawned = new Promise<void>(resolve => { notifySpawn = resolve; });
  let stops = 0;
  const child = Object.assign(new EventEmitter(), {
    pid: 12345, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { stops++; return true; }, unref() {},
  });
  t.mock.method(processes, 'spawn', (executable: string, args: string[]) => {
    if (executable !== 'taskkill.exe') {
      notifySpawn();
      return child;
    }
    assert.deepEqual(args, ['/PID', String(child.pid), '/T', '/F']);
    stops++;
    const killer = new EventEmitter();
    setImmediate(() => killer.emit('close', 0));
    return killer;
  });
  const execution = run.execute();
  await spawned;
  run.canStop = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await run.stop();
  assert.equal(run.status, '正在停止');
  const attempt = run.attempt!;
  assert.equal(await fs.readFile(path.join(attempt.agent, attempt.attemptId + '.stop'), 'utf8'), '');
  t.mock.timers.tick(44_999);
  assert.equal(stops, 0);
  t.mock.timers.tick(1);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(3_000);
  await execution;
  assert.equal(stops, 1);
  assert.equal(run.status, '结果未确认');
  assert.equal(run.releaseConfirmed, false);
  assert.match(run.failureReason ?? '', /等待回放停止超时.*CLI 退出未确认/);
});

test('stop preserves an existing Flow failure and confirmed release when the CLI finishes in time', async t => {
  const run = await startupFixture(t, 'fixture-java.exe');
  let notifySpawn!: () => void;
  const spawned = new Promise<void>(resolve => { notifySpawn = resolve; });
  const child = Object.assign(new EventEmitter(), { pid: 12345, stdout: new PassThrough(), stderr: new PassThrough() });
  t.mock.method(processes, 'spawn', (executable: string) => {
    assert.notEqual(executable, 'taskkill.exe');
    notifySpawn();
    return child;
  });
  const execution = run.execute();
  await spawned;
  run.canStop = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await run.stop();
  const attempt = run.attempt!;
  await fs.mkdir(attempt.attemptDir, { recursive: true });
  await fs.writeFile(path.join(attempt.attemptDir, 'result.json'), JSON.stringify({
    protocol: 'maestro.harmonyos.agent', schemaVersion: 1, kind: 'runResult',
    data: { runId: path.basename(path.dirname(attempt.attemptDir)), attemptId: attempt.attemptId, deviceId: 'fixture',
      cleanup: { state: 'complete', errors: [] }, status: 'failed', error: { message: 'Flow assertion failed.' } },
  }));
  await fs.writeFile(path.join(attempt.agent, attempt.attemptId + '.released'), '');
  child.emit('close', 1, null);
  await execution;
  t.mock.timers.tick(45_000);
  assert.equal(run.status, '失败');
  assert.equal(run.releaseConfirmed, true);
  assert.equal(run.failureReason, 'Flow assertion failed.');
  assert.ok(await run.canRepeat());
  const marker = path.join(attempt.agent, attempt.attemptId + '.released');
  await fs.writeFile(marker, 'unverified');
  assert.equal(await run.canRepeat(), false);
  await fs.writeFile(marker, '');
  const record = path.join(attempt.attemptDir, 'result.json');
  const edited = JSON.parse(await fs.readFile(record, 'utf8'));
  edited.data.cleanup.errors = ['missing receipt'];
  await fs.writeFile(record, JSON.stringify(edited));
  assert.equal(await run.canRepeat(), false);
  edited.data.cleanup.errors = [];
  edited.data.status = 'passed';
  await fs.writeFile(record, JSON.stringify(edited));
  assert.equal(await run.canRepeat(), false);
});

test('a missing Java executable fails before device use and allows rerun', async t => {
  const run = await startupFixture(t, 'missing-java.exe');
  await run.execute();
  assert.equal(run.status, '失败');
  assert.match(run.failureReason ?? '', /ENOENT/);
  assert.equal(run.releaseConfirmed, true);
  assert.equal(run.attempt, undefined);
});

async function blockedBeforeDevice(t: TestContext, changes: object = {}, receipt = 'valid') {
  const run = await startupFixture(t, 'fixture-java.exe');
  let started!: () => void;
  const spawned = new Promise<void>(resolve => { started = resolve; });
  const child = Object.assign(new EventEmitter(), { pid: 12345, stdout: new PassThrough(), stderr: new PassThrough() });
  t.mock.method(processes, 'spawn', () => { started(); return child; });
  const execution = run.execute();
  await spawned;
  const { agent, attemptId, attemptDir } = run.attempt!;
  const data = {
    runId: path.basename(path.dirname(attemptDir)), attemptId, deviceId: 'fixture', sessionId: null,
    status: 'blocked', startedAt: null, failedStepId: null, effects: 'none', cleanup: { state: 'complete', errors: [] },
    error: { code: 'MISSING_SCREENSHOT', message: 'Missing baseline' }, ...changes,
  };
  await fs.mkdir(attemptDir, { recursive: true });
  await fs.writeFile(path.join(attemptDir, 'result.json'), JSON.stringify({
    protocol: 'maestro.harmonyos.agent', schemaVersion: 1, kind: 'runResult', data,
  }));
  const marker = path.join(agent, attemptId + '.not-started');
  if (receipt !== 'missing') await fs.writeFile(marker, receipt === 'valid' ? attemptId :
    receipt === 'extra' ? attemptId + '\n' : 'x'.repeat(attemptId.length));
  if (receipt === 'interactive') {
    await fs.writeFile(marker, attemptId);
    await fs.writeFile(path.join(agent, attemptId + '.interactive'), '');
  }
  child.emit('close', 1, null);
  await execution;
  return { run, marker };
}

test('only a verified offline block permits rerun without a release receipt', async t => {
  const { run, marker } = await blockedBeforeDevice(t);
  assert.equal(run.status, '失败');
  assert.equal(run.failureReason, 'Missing baseline');
  assert.equal(run.releaseConfirmed, false);
  assert.equal(run.notStarted, true);
  assert.equal(await run.canReuseDevice(), true);
  await fs.writeFile(marker, 'changed');
  assert.equal(await run.canReuseDevice(), false);
  assert.equal(run.notStarted, false);
});

test('an invalid, contradictory or stale not-started receipt cannot substitute for device release', async t => {
  for (const receipt of ['missing', 'wrong-id', 'extra', 'interactive']) {
    await t.test(receipt, async subtest => {
      const { run } = await blockedBeforeDevice(subtest, {}, receipt);
      assert.equal(await run.canReuseDevice(), false);
    });
  }
  for (const changes of [
    { deviceId: 'another' }, { runId: 'other' }, { attemptId: 'other' }, { startedAt: '2026-12-23T00:00:00Z' },
    { failedStepId: 'failed' }, { sessionId: 'started' }, { effects: 'unknown' }, { status: 'failed' },
    { cleanup: { state: 'pending', errors: [] } }, { cleanup: { state: 'complete', errors: ['failed'] } },
  ]) {
    await t.test(JSON.stringify(changes), async subtest => {
      const { run } = await blockedBeforeDevice(subtest, changes);
      assert.equal(run.notStarted, false);
      assert.equal(await run.canReuseDevice(), false);
    });
  }
});
