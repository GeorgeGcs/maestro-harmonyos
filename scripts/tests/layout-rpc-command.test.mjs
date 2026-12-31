import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { emulatorListening, ownsDaemon, readInventory, rpcTargets, runLayoutCommand, verifyAgentDigest, withPreparedPair } from '../with-harmonyos-layout-rpc.mjs';

test('two preparations hold both leases through one command and drain both cleanups', { timeout: 3000 }, async () => {
  const active = new Set();
  const second = Promise.withResolvers();
  let invoked = 0;
  const result = await withPreparedPair(async (index, ready) => {
    active.add(index);
    if (index === 0) await second.promise;
    else second.resolve();
    try { return await ready(); }
    finally { active.delete(index); }
  }, async () => {
    invoked++;
    assert.deepEqual([...active].sort(), [0, 1]);
    return 13;
  });
  assert.equal(result, 13);
  assert.equal(invoked, 1);
  assert.equal(active.size, 0);
});

test('failed or cancelled preparation unblocks its peer and never launches a partial batch', { timeout: 3000 }, async () => {
  const never = () => assert.fail('must not dispatch');
  for (const target of [0, 1]) {
    let drained = false;
    await assert.rejects(withPreparedPair(async (i, ready) => {
      if (i === target) throw new Error('missing');
      try { return await ready(); } finally { await new Promise(r => setImmediate(r)); drained = true; }
    }, never), /missing/);
    assert.ok(drained);
    assert.notEqual(await withPreparedPair((i, ready) => i === target ? 130 : ready(), never), 0);
  }
});

test('command exceptions and independent cleanup failures are preserved', { timeout: 3000 }, async () => {
  await assert.rejects(withPreparedPair((_, ready) => ready(), () => { throw new Error('dispatch'); }), /dispatch/);
  await assert.rejects(withPreparedPair(async (index, ready) => {
    await ready();
    await new Promise(r => setImmediate(r));
    throw new Error('close ' + index);
  }, () => 0), /close 0\nclose 1/);
});

test('one fresh ps and stat observation per ownership check, never reused across fences', async () => {
  let calls = 0;
  const expected = { pid: '142', args: 'singleness', started: '23456' };
  const shell = (pid, start, exists = true) => async cmd => {
    calls++;
    assert.match(cmd, /ps -A -o PID,ARGS .*cat \/proc\/142\/stat/);
    const marker = cmd.match(/MAESTRO_STAT_[0-9a-f-]+/)[0];
    const rows = exists ? '142 /system/bin/uitest start-daemon singleness\r\n' : '';
    const stat = start ? `${pid} (uitest) S ${'1 '.repeat(18)}${start} 0` : '';
    return ` PID ARGS\r\n${rows}\r\n${marker}\r\n${stat}\r\n`;
  };
  assert.equal(await ownsDaemon(shell('142', '23456'), expected), true);
  assert.equal(await ownsDaemon(shell('142', '23457'), expected), false);
  assert.equal(await ownsDaemon(shell(null, null, false), expected), false);
  await assert.rejects(ownsDaemon(shell('142', null), expected), /start time/);
  await assert.rejects(ownsDaemon(shell('143', '23456'), expected), /start time/);
  await assert.rejects(ownsDaemon(async () => 'PID ARGS\n', expected), /Incomplete/);
  await assert.rejects(ownsDaemon(shell('142', '23456'), { ...expected, pid: '142 1' }), /Invalid/);
  assert.equal(calls, 5);
});

test('independent reads overlap but failure waits for the last in-flight inventory read', async () => {
  let resolve, finished = false;
  const shared = new Promise(done => { resolve = done; });
  const result = readInventory([async () => { await shared; finished = true; }, () => { throw new Error('first'); }]);
  await new Promise(done => setImmediate(done));
  assert.equal(finished, false);
  resolve();
  await assert.rejects(result, /first/);
  assert.equal(finished, true);
  assert.deepEqual(await readInventory([() => 1, async () => 2]), [1, 2]);
});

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

async function rpcFixture(t) {
  const temp = await mkdtemp(path.join(tmpdir(), 'maestro-rpc-preparation-'));
  const processes = new Map();
  t.after(async () => {
    for (const child of processes.keys()) {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    }
    await Promise.allSettled([...processes.values()]);
    await rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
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
  async close() { return { code: Number(process.env.RPC_FIXTURE_EXIT ?? 0), signal: null, forced: false }; },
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
    const result = once(child, 'close').then(([code]) => ({ code, stdout, stderr }));
    processes.set(child, result);
    child.once('close', () => processes.delete(child));
    return { child, result };
  };
  const sibling = randomUUID();
  const pair = device + ',' + sibling;
  return { temp, device, sibling, pair, marker, command, start };
}

test('observer failures do not erase the command exit status', { timeout: 25_000 }, async t => {
  const { start, command } = await rpcFixture(t);
  const crashed = await start([], { RPC_FIXTURE_EXIT: '4' }).result;
  assert.equal(crashed.code, 1);
  assert.match(crashed.stderr, /CLI_EXIT_FAILED/);
  assert.equal(crashed.stdout, '');
  const original = await start(command, { RPC_FIXTURE_EXIT: '4' }).result;
  assert.equal(original.code, 13);
  assert.match(original.stderr, /CLI_EXIT_FAILED/);
});

test('repetition isolates output, accounts for both devices and stops on a failed command', { timeout: 25_000 }, async t => {
  const { start, command, pair, device, temp } = await rpcFixture(t);
  const repeated = path.join(temp, 'repeated');
  const series = ['--repeat', '2', '--runs-dir', repeated, '--', process.execPath, '-e', 'console.log(process.argv[1])', '{runDir}'];
  const ok = await start(series, {}, pair).result;
  assert.equal(ok.code, 0, ok.stderr);
  assert.deepEqual(ok.stdout.trim().split(/\r?\n/), ['run-001', 'run-002'].map(p => path.join(repeated, p)));
  const receipt = JSON.parse(await readFile(path.join(repeated, 'timings.json'), 'utf8'));
  assert.equal(receipt.events.filter(e => e.name === 'preflight').length, 4);
  assert.equal(receipt.events.filter(e => e.name === 'releaseCheck').length, 4);
  assert.equal(receipt.events.filter(e => e.name === 'observerClose').length, 1);
  assert.equal(receipt.events.filter(e => e.name === 'command' && e.exitCode === 0).length, 2);
  assert.ok(receipt.events.every(e => e.completed && e.durationMs >= 0 && e.offsetMs >= 0));
  assert.ok(!JSON.stringify(receipt).includes(device));
  assert.equal((await start(series).result).code, 1);
  const stopped = path.join(temp, 'stopped');
  const early = await start(['--repeat', '2', '--runs-dir', stopped, ...command, '{runDir}']).result;
  assert.equal(early.code, 13);
  assert.ok(!(await readdir(stopped)).includes('run-002'));
  assert.equal((await start(['--repeat', '2', '--runs-dir', stopped + '-bad', ...command]).result).code, 1);
});

test('paired preparation dispatches once and drops both leases on refusal', { timeout: 25_000 }, async t => {
  const { start, command, device, sibling, pair, temp } = await rpcFixture(t);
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
});

test('parallel preparation requires two available devices and dispatches once', { timeout: 25_000 }, async t => {
  const { start, command, pair, device, temp } = await rpcFixture(t);
  const concurrent = await start(['--parallel-preparation', '--', process.execPath, '-e', "console.log('once');process.exit(13)"], {}, pair).result;
  assert.equal(concurrent.code, 13, concurrent.stderr);
  assert.equal(concurrent.stdout.trim(), 'once');
  const peerBusy = await start(['--parallel-preparation', ...command], { RPC_BUSY_TARGET: device }, pair).result;
  assert.equal(peerBusy.code, 1);
  assert.match(peerBusy.stderr, /unavailable/);
  assert.equal((await readdir(temp)).filter(n => n.endsWith('.lock')).length, 0);
  const badCount = await start(['--parallel-preparation', ...command]).result;
  assert.equal(badCount.code, 1);
  assert.match(badCount.stderr, /two independent devices/);
});

test('interrupting preflight releases the host lease without a dispatch marker', { timeout: 25_000 }, async t => {
  const { start, command, temp, marker } = await rpcFixture(t);
  const watching = start(command, { RPC_FIXTURE_HANG: 'yes' });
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
});

test('preparation recovery archives a retained marker only when the device is idle', { timeout: 25_000 }, async t => {
  const { start, command, temp, marker } = await rpcFixture(t);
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
});

test('a wrapper killed after dispatch leaves a marker until explicit recovery', { timeout: 25_000 }, async t => {
  const { start, command, temp, marker } = await rpcFixture(t);
  // Keep the child alive through the contention check, even on a busy Windows runner.
  const hold = path.join(temp, 'hold');
  await writeFile(hold, '');
  const running = start(['--', process.execPath, '-e', `
    const fs = require('node:fs');
    const hold = process.argv[1];
    console.log('command dispatched ' + process.pid);
    const deadline = Date.now() + 20_000;
    const timer = setInterval(() => {
      if (fs.existsSync(hold) && Date.now() < deadline) return;
      clearInterval(timer);
      if (fs.existsSync(hold)) process.exitCode = 1;
    }, 50);
  `, hold]);
  const [dispatched] = await Promise.race([
    once(running.child.stdout, 'data'),
    running.result.then(result => { throw new Error(result.stderr || 'Wrapped command ended before dispatch.'); }),
  ]);
  const commandPid = Number(/^command dispatched (\d+)\s*$/.exec(dispatched)?.[1]);
  assert.ok(Number.isSafeInteger(commandPid) && commandPid > 0);
  assert.ok((await readdir(temp)).includes(marker));
  assert.match((await start(['--recover-preparation']).result).stderr, /host lease/);
  // The command inherits the wrapper's pipes. Waiting for 'close' before
  // releasing the command can deadlock, and Windows can end both processes.
  const exited = once(running.child, 'exit');
  assert.ok(running.child.kill('SIGKILL'));
  await exited;
  await rm(hold);
  await running.result;
  const deadline = Date.now() + 5_000;
  for (;;) {
    try { process.kill(commandPid, 0); }
    catch (error) {
      assert.equal(error.code, 'ESRCH');
      break;
    }
    if (Date.now() >= deadline) assert.fail('Dispatched command is still running.');
    await pause(50);
  }
  assert.match((await start(command).result).stderr, /--recover-preparation/);
  assert.equal((await start(['--recover-preparation']).result).code, 0);
  assert.equal((await start(command).result).code, 13);
});
