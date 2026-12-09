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

test('a missing Java executable fails before device use and allows rerun', async t => {
  const run = await startupFixture(t, 'missing-java.exe');
  await run.execute();
  assert.equal(run.status, '失败');
  assert.match(run.failureReason ?? '', /ENOENT/);
  assert.equal(run.releaseConfirmed, true);
  assert.equal(run.attempt, undefined);
});
