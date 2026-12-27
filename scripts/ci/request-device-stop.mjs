import fs from 'node:fs/promises';
import path from 'node:path';
import { isMain } from '../is-main.mjs';
import { parseArgs } from 'node:util';
import { hash, noLinks, readBytes, requireValue, samePath, uniqueJson, uuid } from '../validation/io.mjs';

async function emptyMarker(file) {
  await noLinks(file);
  const stats = await fs.lstat(file);
  requireValue(stats.isFile() && stats.size === 0 && stats.nlink === 1, 'Invalid control marker.');
}

async function absent(file) {
  await noLinks(file);
  try { await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Error('The attempt already ended. Check the job result and device state.');
}

function validId(value) { return typeof value === 'string' && uuid.test(value); }

// The outer launch UUID selects an immutable control path. The runner creates
// its own launch UUID, so bind the two records through device, run and attempt.
export async function requestDeviceStop({ stateDirectory, deviceId, launchId }) {
  requireValue(typeof stateDirectory === 'string' && path.isAbsolute(stateDirectory) &&
    !/^[\\/]{2}/.test(stateDirectory) && typeof deviceId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(deviceId)
    && validId(launchId), 'Expected a local absolute state directory, device and CI launch ID.');
  const root = path.resolve(stateDirectory);
  const controlPath = path.join(root, 'launches', launchId + '.json');
  const agent = path.join(root, 'agent');
  const statePath = path.join(root, hash(deviceId) + '.json');
  const read = async file => uniqueJson(await readBytes(file, 4 * 1024 * 1024));
  const state = await read(statePath);
  requireValue(state?.protocol === 'maestro.harmonyos.ci-device' && state.schemaVersion === 1 &&
    state.kind === 'single' && state.state === 'running' && state.deviceId === deviceId &&
    state.launchId === launchId && validId(state.runId) && validId(state.attemptId) &&
    samePath(state.controlRecordPath, controlPath) && samePath(state.agentRoot, agent),
    'No running single-device job matches this launch ID.');
  const { runId, attemptId } = state;
  const result = path.join(agent, 'runs', runId, attemptId, 'result.json');
  const control = await read(controlPath);
  requireValue(control?.protocol === 'maestro.harmonyos.runner-control' && control.schemaVersion === 1 &&
    validId(control.launchId) && control.phase === 'running' && control.deviceId === deviceId &&
    control.runId === runId && control.attemptId === attemptId && control.processExitObserved === false &&
    control.terminationRequested === false && samePath(control.runResultPath, result),
    'Runner identity changed or the runner has already stopped.');
  const prefix = path.join(agent, attemptId);
  await emptyMarker(prefix + '.interactive');
  await absent(prefix + '.released');
  // The agent publishes result.json on every step, including while it is still running.
  const envelope = await read(result);
  const active = envelope?.data;
  requireValue(envelope?.protocol === 'maestro.harmonyos.agent' && envelope.schemaVersion === 1 &&
    envelope.kind === 'runResult' && active?.runId === runId && active.attemptId === attemptId &&
    active.deviceId === deviceId && active.status === 'running' && active.endedAt == null,
    'This attempt is not running. Check the result before requesting a stop.');
  const stop = prefix + '.stop';
  await noLinks(stop);
  // A late request can at most leave a marker for the old attempt. Never target
  // another attempt, delete state, terminate a JVM or infer release here.
  requireValue(JSON.stringify(state) === JSON.stringify(await read(statePath)), 'Job state changed. Check its result.');
  let alreadyRequested = false;
  try {
    const handle = await fs.open(stop, 'wx', 0o600);
    await handle.close();
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    await emptyMarker(stop);
    alreadyRequested = true;
  }
  return { launchId, runId, attemptId, status: 'requested', alreadyRequested };
}

if (isMain(import.meta)) {
  try {
    const { values } = parseArgs({ options: {
      'state-directory': { type: 'string' }, device: { type: 'string' }, 'launch-id': { type: 'string' },
    } });
    const receipt = await requestDeviceStop({ stateDirectory: values['state-directory'], deviceId: values.device, launchId: values['launch-id'] });
    console.log(JSON.stringify(receipt));
  } catch (error) {
    console.error('Stop request rejected:', error.code || error.message);
    process.exitCode = 1;
  }
}
