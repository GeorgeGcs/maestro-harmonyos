import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { InteractiveRun } from '../src/interactive-run';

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
