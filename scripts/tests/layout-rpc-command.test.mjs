import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { emulatorListening, rpcTargets, runLayoutCommand, verifyAgentDigest } from '../with-harmonyos-layout-rpc.mjs';

test('distinguish missing, unreadable and mismatching RPC agents even on a successful HDC exit', () => {
  const sha = 'a'.repeat(64), file = '/data/local/tmp/agent.so';
  assert.doesNotThrow(() => verifyAgentDigest(sha + '  ' + file + ' \r\n', sha));
  assert.throws(() => verifyAgentDigest('sha256sum: ' + file + ': No such file or directory', sha), /missing/);
  assert.throws(() => verifyAgentDigest('Permission denied', sha), /Could not read/);
  assert.throws(() => verifyAgentDigest(sha + '  /another/file', sha), /Could not read/);
  assert.throws(() => verifyAgentDigest(sha + '  ' + file + '\nwarning', sha), /Could not read/);
  assert.throws(() => verifyAgentDigest(sha + '  ' + file, 'b'.repeat(64)), /differs/);
});

test('only a single loopback listener on a known emulator is accepted', () => {
  const header = 'Active Internet connections (only servers)\r\nProto Recv-Q Send-Q Local Address Foreign Address State\r\n';
  const listener = 'tcp 0 0 127.0.0.1:8012 0.0.0.0:* LISTEN\r\n';
  const other = 'tcp6 0 0 :::8012 :::* LISTEN\r\n';
  assert.equal(emulatorListening(header), false);
  assert.equal(emulatorListening(header + listener.replace('8012', '18012')), false);
  assert.equal(emulatorListening(header + listener), true);
  // Toybox on API 22 may include established connections even with netstat -ltn.
  assert.equal(emulatorListening(header + listener.replace('LISTEN', 'ESTABLISHED')), false);
  assert.equal(emulatorListening(header + listener + listener.replace('LISTEN', 'TIME_WAIT')), true);
  for (const invalid of ['', listener, header + 'denied', header + listener + other, header + other,
    header + listener.replace('127.0.0.1', '0.0.0.0'), header + listener.replace('LISTEN', 'CLOSED')]) {
    assert.throws(() => emulatorListening(invalid), /emulator/);
  }
});

test('multiple targets require a bounded, distinct list and an unambiguous hash per target', () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  assert.deepEqual(rpcTargets('A, 127.0.0.1:15555', a), [
    { deviceId: 'A', sha: a }, { deviceId: '127.0.0.1:15555', sha: a },
  ]);
  assert.deepEqual(rpcTargets('B,A', b + ',' + a), [{ deviceId: 'B', sha: b }, { deviceId: 'A', sha: a }]);
  for (const ids of ['-t', 'a,a', 'a, a', 'a,,b', 'A,', ',A', '', 'a;bad', new Array(17).fill('').map((_, i) => i).join(',')]) {
    assert.throws(() => rpcTargets(ids));
  }
  assert.throws(() => rpcTargets('a,b', a + ',' + b + ',' + b));
  assert.throws(() => rpcTargets('a,b', a + ','));
  assert.throws(() => rpcTargets('a,b', a, true));
});

for (const [signal, exit] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  test('RPC wrapper bounds a running command after ' + signal, { timeout: 5000 }, async () => {
    const abort = new AbortController();
    const command = [process.execPath, '-e', "process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); setInterval(() => {}, 1000)"];
    const result = runLayoutCommand(command, process.env, abort.signal, 200);
    const timer = setTimeout(() => abort.abort(signal), 400);
    try { assert.equal(await result, exit); } finally { clearTimeout(timer); }
    assert.equal(await runLayoutCommand(['missing-child'], process.env, abort.signal), exit);
  });
}

test('retains leases only during RPC dispatch and recovers an abandoned marker after idle verification', { timeout: 25000 }, async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'maestro-rpc-preparation-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const device = randomUUID();
  const marker = 'maestro-harmonyos-rpc-' + createHash('sha256').update(device).digest('hex') + '.lock';
  await mkdir(path.join(temp, 'lib'));
  const fixture = path.join(temp, 'preflight.mjs');
  const client = new URL('../../examples/agent-client/client.mjs', import.meta.url).href;
  await writeFile(fixture, 'import { AgentClient } from ' + JSON.stringify(client) + `
AgentClient.spawn = () => ({
  async request(method, params) {
    if (process.env.RPC_FIXTURE_HANG === 'yes') {
      console.log('preflight ready');
      await new Promise(resolve => setTimeout(resolve, 15000));
    }
    return { data: { checks: [
      { name: 'deviceLock', code: params.deviceId === process.env.RPC_BUSY_TARGET ? 'DEVICE_LOCK_BUSY' : (process.env.RPC_FIXTURE_LOCK || 'DEVICE_LOCK_AVAILABLE') },
      { name: 'layoutRpcListener', code: 'UITEST_RPC_LISTENER_PRESENT' },
    ] } };
  },
  async close() {},
});
`);
  const script = fileURLToPath(new URL('../with-harmonyos-layout-rpc.mjs', import.meta.url));
  const command = ['--', process.execPath, '-e', 'process.exit(13)'];
  const start = (args, env = {}, id = device) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(fixture).href, script, '--cli-dir', temp, '--device', id, ...args], {
      env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, ...env },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    return { child, result: once(child, 'close').then(([code]) => ({ code, stdout, stderr })) };
  };
  const sibling = randomUUID();
  const pair = device + ',' + sibling;
  const inventory = await start([], {}, pair).result;
  assert.deepEqual(JSON.parse(inventory.stdout).map(s => s.deviceId), [device, sibling]);
  const denied = await start(command, { RPC_BUSY_TARGET: sibling }, pair).result;
  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /unavailable/);
  assert.equal((await readdir(temp)).filter(n => n.endsWith('.lock')).length, 0);
  const onceOnly = await start(['--', process.execPath, '-e', "console.log('invoked');process.exit(13)"], {}, pair).result;
  assert.equal(onceOnly.code, 13, onceOnly.stderr);
  assert.equal(onceOnly.stdout.trim(), 'invoked');
  assert.equal((await readdir(temp)).filter(n => n.endsWith('.lock')).length, 0);
  const watching = start(command, { RPC_FIXTURE_HANG: 'yes' });
  t.after(() => { if (watching.child.exitCode === null && !watching.child.signalCode) watching.child.kill('SIGKILL'); });
  const [ready] = await Promise.race([
    once(watching.child.stdout, 'data'),
    watching.result.then(result => { throw new Error(result.stderr || 'Preflight fixture ended before becoming ready.'); }),
  ]);
  assert.match(ready, /preflight ready/);
  const contender = await start(command).result;
  assert.equal(contender.code, 1);
  assert.match(contender.stderr, /host lease/);
  assert.equal((await start([]).result).code, 0);
  assert.equal((await start(command, {}, randomUUID()).result).code, 13);
  assert.ok(!(await readdir(temp)).includes(marker));
  watching.child.kill('SIGKILL');
  await watching.result;
  assert.equal((await start(command).result).code, 13);
  assert.ok(!(await readdir(temp)).includes(marker));

  await writeFile(path.join(temp, marker), '');
  const refused = await start(command).result;
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--recover-preparation/);
  const busy = await start(['--recover-preparation'], { RPC_FIXTURE_LOCK: 'DEVICE_LOCK_BUSY' }).result;
  assert.match(busy.stderr, /unavailable/);
  assert.ok((await readdir(temp)).includes(marker));
  const recovered = await start(['--recover-preparation']).result;
  assert.equal(recovered.code, 0, recovered.stderr);
  assert.ok((await readdir(temp)).some(name => name.startsWith(marker + '.recovered-')));
  assert.equal((await start(command).result).code, 13);

  const running = start(['--', process.execPath, '-e', "console.log('command dispatched'); setTimeout(() => {}, 1800)"]);
  t.after(() => { if (running.child.exitCode === null && !running.child.signalCode) running.child.kill('SIGKILL'); });
  const [dispatched] = await Promise.race([
    once(running.child.stdout, 'data'),
    running.result.then(result => { throw new Error(result.stderr || 'Wrapped command ended before dispatch.'); }),
  ]);
  assert.match(dispatched, /command dispatched/);
  assert.ok((await readdir(temp)).includes(marker));
  assert.match((await start(['--recover-preparation']).result).stderr, /host lease/);
  running.child.kill('SIGKILL');
  await running.result;
  assert.match((await start(command).result).stderr, /--recover-preparation/);
  assert.equal((await start(['--recover-preparation']).result).code, 0);
  assert.equal((await start(command).result).code, 13);
});
