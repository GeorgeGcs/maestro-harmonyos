import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { AgentClient, RemoteError } from '../../examples/agent-client/client.mjs';
import { inspect } from '../doctor.mjs';

test('doctor needs both a valid reply and a clean, confirmed process exit', async t => {
  setHdcEnvironment(t, undefined);
  const root = await mkdtemp(path.join(tmpdir(), 'doctor-bridge-exit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'lib'));
  await writeFile(path.join(root, 'lib', 'fixture.jar'), '');
  const execTool = async tool => {
    if (tool === 'java-ok') return { stdout: '', stderr: 'openjdk version "17.0.10"' };
    throw new Error('HDC unavailable');
  };
  let scenario;
  const clean = { code: 0, signal: null, forced: false };
  t.mock.method(AgentClient, 'spawn', () => ({
    async request() {
      if (scenario.invalid) throw new Error('primary request error');
      return { data: { methods: ['agent.preflight'] } };
    },
    profileError: true,
    failure: scenario.failure,
    async close() {
      if (scenario.throws) throw new Error('secondary shutdown error');
      return scenario.exit;
    },
  }));
  for (scenario of [
    { exit: clean, expected: 'CLI_READY', state: 'ready' },
    { exit: { ...clean, code: 1 }, expected: 'CLI_EXIT_FAILED', state: 'blocked' },
    { exit: { ...clean, forced: true }, expected: 'CLI_EXIT_FORCED' },
    { exit: { ...clean, signal: 'SIGTERM' }, expected: 'CLI_EXIT_SIGNAL' },
    { exit: { ...clean, exitUnknown: true }, expected: 'CLI_EXIT_UNCONFIRMED' },
    { exit: { code: 0 }, expected: 'CLI_EXIT_UNCONFIRMED' },
    { exit: clean, failure: new Error('bad trailing response'), expected: 'CLI_PROTOCOL_FAILED' },
    { throws: true, invalid: true, expected: 'CLI_UNCONFIRMED' },
  ]) {
    const result = await inspect({ java: 'java-ok', 'cli-dir': root }, execTool);
    assert.equal(result.readiness, scenario.state ?? 'unknown');
    const cli = result.checks.filter(c => c.name === 'cli');
    assert.equal(cli.length, 1);
    assert.equal(cli[0].code, scenario.expected);
    if (scenario.exit?.code === 1) assert.match(cli[0].message, /AppData/);
    if (scenario.invalid) {
      assert.match(cli[0].message, /primary request error/);
      assert.equal(result.checks.at(-1).code, 'CLI_EXIT_UNCONFIRMED');
    }
  }
});

const doctor = fileURLToPath(new URL('../doctor.mjs', import.meta.url));

test('doctor help distinguishes the required bundle from a discoverable launch ability', () => {
  const result = spawnSync(process.execPath, [doctor, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--app <bundle>\s+Required for launchApp/);
  assert.match(result.stdout, /--ability <name>\s+Optional when the bundle has a unique launch ability/);
});

test('an empty CI device argument cannot select host-only preflight', () => {
  for (const device of ['', '  ']) {
    const result = spawnSync(process.execPath, [doctor, '--device', device, '--json'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /nonempty device ID/);
    assert.equal(result.stdout, '');
  }
});

test('a device-scoped flag cannot silently select host checks when its value is empty', () => {
  for (const option of ['--app=', '--ability=', '--module=']) {
    const result = spawnSync(process.execPath, [doctor, option, '--json'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /require --device/);
    assert.equal(result.stdout, '');
  }
});

test('another installed executable that accepts -v is rejected as HDC', async t => {
  const empty = await mkdtemp(path.join(tmpdir(), 'doctor-wrong-tool-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [doctor, '--hdc', process.execPath, '--java', path.join(empty, 'missing-java'),
    '--cli-dir', empty, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).checks.find(check => check.name === 'hdc').code, 'HDC_REQUIRED');
});

test('preflight distinguishes rejected input from a transport failure', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'doctor-preflight-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'lib'));
  await writeFile(path.join(root, 'lib', 'fixture.jar'), '');
  const execTool = async (tool, [flag]) => {
    if (tool === 'fixture-java' && flag === '-version') return { stdout: '', stderr: 'openjdk version "17.0.10"' };
    if (tool === 'fixture-hdc' && flag === '-v') return { stdout: '', stderr: 'Ver: 3.2.0d' };
    if (tool === 'fixture-hdc' && flag === '-h') return { stdout: '', stderr: ' list targets [-v]   - List all devices status' };
    assert.fail(`Unexpected host probe: ${tool} ${flag}`);
  };
  let error = new RemoteError({ kind: 'invalid_input', code: 'INVALID_PARAMS', message: 'commands cannot contain duplicates.' });
  t.mock.method(AgentClient, 'spawn', () => ({
    async request(method) {
      if (method === 'agent.describe') return { data: { methods: ['agent.preflight'] } };
      assert.equal(method, 'agent.preflight');
      throw error;
    },
    async close() { return { code: 0, signal: null, forced: false }; },
  }));
  const options = { device: 'test', command: ['tapOn', 'tapOn'], java: 'fixture-java', hdc: 'fixture-hdc', 'cli-dir': root };
  const blocked = await inspect(options, execTool);
  assert.equal(blocked.readiness, 'blocked');
  assert.equal(blocked.checks.find(check => check.name === 'hdc').code, 'HDC_READY');
  assert.equal(blocked.checks.find(check => check.name === 'preflight').code, 'INVALID_PARAMS');

  error = new Error('Bridge exited.');
  const unknown = await inspect(options, execTool);
  assert.equal(unknown.readiness, 'unknown');
  assert.equal(unknown.checks.find(check => check.name === 'preflight').code, 'PREFLIGHT_UNCONFIRMED');
});

function setHdcEnvironment(t, value) {
  const previous = process.env.MAESTRO_HARMONYOS_HDC;
  t.after(() => {
    if (previous === undefined) delete process.env.MAESTRO_HARMONYOS_HDC;
    else process.env.MAESTRO_HARMONYOS_HDC = previous;
  });
  if (value === undefined) delete process.env.MAESTRO_HARMONYOS_HDC;
  else process.env.MAESTRO_HARMONYOS_HDC = value;
}

test('a usable CLI is ready without auto-detected HDC, and an explicit HDC check still fails', async t => {
  setHdcEnvironment(t, undefined);
  const root = await mkdtemp(path.join(tmpdir(), 'doctor-host-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'lib'));
  await writeFile(path.join(root, 'lib', 'fixture.jar'), '');
  const execTool = async tool => {
    if (tool === 'fixture-java') return { stdout: '', stderr: 'openjdk version "17.0.10"' };
    throw new Error('No HDC in the fixture');
  };
  t.mock.method(AgentClient, 'spawn', () => ({
    async request(method) {
      assert.equal(method, 'agent.describe');
      return { data: { methods: ['agent.preflight'] } };
    },
    async close() { return { code: 0, signal: null, forced: false }; },
  }));
  const options = { java: 'fixture-java', 'cli-dir': root };
  const host = await inspect(options, execTool);
  assert.equal(host.readiness, 'ready');
  assert.equal(host.checks.find(check => check.code === 'HDC_UNAVAILABLE').required, false);
  for (const required of [{ hdc: 'missing-hdc' }, { device: 'fixture-device' }]) {
    const result = await inspect({ ...options, ...required }, execTool);
    assert.equal(result.readiness, 'blocked');
    assert.equal(result.checks.find(check => check.code === 'HDC_REQUIRED').required, true);
  }
});

test('an explicit HDC configured through MAESTRO_HARMONYOS_HDC is required like --hdc', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'doctor-env-hdc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'lib'));
  await writeFile(path.join(root, 'lib', 'fixture.jar'), '');
  const execTool = async tool => {
    if (tool === 'fixture-java') return { stdout: '', stderr: 'openjdk version "17.0.10"' };
    throw new Error('No HDC in the fixture');
  };
  t.mock.method(AgentClient, 'spawn', () => ({
    async request(method) {
      assert.equal(method, 'agent.describe');
      return { data: { methods: ['agent.preflight'] } };
    },
    async close() { return { code: 0, signal: null, forced: false }; },
  }));
  setHdcEnvironment(t, 'missing-hdc');
  const result = await inspect({ java: 'fixture-java', 'cli-dir': root }, execTool);
  assert.equal(result.readiness, 'blocked');
  assert.equal(result.checks.find(check => check.code === 'HDC_REQUIRED').required, true);
});
