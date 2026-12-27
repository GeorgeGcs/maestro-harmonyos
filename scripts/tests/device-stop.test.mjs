import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { requestDeviceStop } from '../ci/request-device-stop.mjs';
import { hash } from '../validation/io.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'maestro-ci-stop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const agent = path.join(root, 'agent');
  const deviceId = '127.0.0.1:15555';
  const launchId = randomUUID(), runId = randomUUID(), attemptId = randomUUID();
  const statePath = path.join(root, hash(deviceId) + '.json');
  const controlPath = path.join(root, 'launches', launchId + '.json');
  const result = path.join(agent, 'runs', runId, attemptId, 'result.json');
  const prefix = path.join(agent, attemptId);
  const state = { protocol: 'maestro.harmonyos.ci-device', schemaVersion: 1, kind: 'single',
    state: 'running', deviceId, launchId, runId, attemptId, controlRecordPath: controlPath, agentRoot: agent };
  const control = { protocol: 'maestro.harmonyos.runner-control', schemaVersion: 1, launchId: randomUUID(),
    phase: 'running', deviceId, runId, attemptId, runResultPath: result, processExitObserved: false,
    terminationRequested: false };
  const options = { stateDirectory: root, deviceId, launchId };
  const save = async () => {
    await fs.writeFile(statePath, JSON.stringify(state));
    await fs.writeFile(controlPath, JSON.stringify(control));
  };
  await fs.mkdir(path.dirname(controlPath));
  await fs.mkdir(path.dirname(result), { recursive: true });
  await fs.writeFile(prefix + '.interactive', '');
  await fs.writeFile(result, JSON.stringify({ protocol: 'maestro.harmonyos.agent', schemaVersion: 1,
    kind: 'runResult', data: { status: 'running', endedAt: null, deviceId, runId, attemptId } }));
  await save();
  return { options, state, control, save, prefix, statePath, result, controlPath, stop: prefix + '.stop' };
}

test('a matching attempt accepts one marker and acknowledges duplicate requests without reporting release', async t => {
  const f = await fixture(t);
  const once = await requestDeviceStop(f.options);
  assert.deepEqual(once, { launchId: f.state.launchId, runId: f.state.runId, attemptId: f.state.attemptId,
    status: 'requested', alreadyRequested: false });
  assert.equal((await requestDeviceStop(f.options)).alreadyRequested, true);
  assert.equal((await fs.stat(f.stop)).size, 0);
  assert.deepEqual(JSON.parse(await fs.readFile(f.statePath)), f.state);
  assert.deepEqual(JSON.parse(await fs.readFile(f.controlPath)), f.control);
});

test('a stale stop or mismatched runner cannot target the next device session', async t => {
  const f = await fixture(t);
  await assert.rejects(requestDeviceStop({ ...f.options, launchId: randomUUID() }));
  await assert.rejects(requestDeviceStop({ ...f.options, deviceId: 'another' }));
  await assert.rejects(requestDeviceStop({ ...f.options, launchId: '../foreign' }));
  for (const [record, key, value] of [
    [f.state, 'agentRoot', path.dirname(f.prefix) + '-other'], [f.state, 'kind', 'matrix'],
    [f.state, 'state', 'unknown'], [f.state, 'controlRecordPath', f.statePath],
    [f.control, 'runId', randomUUID()], [f.control, 'attemptId', randomUUID()],
    [f.control, 'phase', 'exited'], [f.control, 'terminationRequested', true],
    [f.control, 'processExitObserved', true], [f.control, 'runResultPath', f.stop],
  ]) {
    const before = record[key];
    record[key] = value;
    await f.save();
    await assert.rejects(requestDeviceStop(f.options), undefined, key);
    record[key] = before;
  }
  await assert.rejects(fs.stat(f.stop), { code: 'ENOENT' });
});

test('require an active interactive attempt without a terminal result or release', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.prefix + '.released', '');
  await assert.rejects(requestDeviceStop(f.options), /ended/);
  await fs.unlink(f.prefix + '.released');
  const envelope = JSON.parse(await fs.readFile(f.result));
  for (const change of [{ status: 'cancelled' }, { status: 'passed' }, { endedAt: 'now' }, { attemptId: randomUUID() }]) {
    await fs.writeFile(f.result, JSON.stringify({ ...envelope, data: { ...envelope.data, ...change } }));
    await assert.rejects(requestDeviceStop(f.options), /not running/);
  }
  await fs.unlink(f.result);
  await assert.rejects(requestDeviceStop(f.options), { code: 'ENOENT' });
  await fs.writeFile(f.result, JSON.stringify(envelope));
  await fs.unlink(f.prefix + '.interactive');
  await assert.rejects(requestDeviceStop(f.options), { code: 'ENOENT' });
  await assert.rejects(fs.stat(f.stop), { code: 'ENOENT' });
});

test('do not follow redirected control files or overwrite someone else’s file', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.stop, 'other');
  await assert.rejects(requestDeviceStop(f.options), /marker/);
  assert.equal(await fs.readFile(f.stop, 'utf8'), 'other');
  await fs.unlink(f.stop);
  const original = path.dirname(f.controlPath);
  await fs.rename(original, original + '-old');
  await fs.symlink(original + '-old', original, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(requestDeviceStop(f.options), /link/);
  await assert.rejects(fs.stat(f.stop), { code: 'ENOENT' });
});
