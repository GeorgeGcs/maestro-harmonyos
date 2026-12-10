import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { BridgeClient, BridgeError } from '../src/bridge';
import { RecorderSession } from '../src/session';
import { MAX_BRIDGE_RESPONSE_BYTES } from '../src/protocol';
const fixture = path.resolve(__dirname, '../../test/fixtures/bridge.cjs');
function bridge(timeout = 3000) { return new BridgeClient({ executable: process.execPath, args: [fixture], cwd: process.cwd(), env: process.env }, () => {}, timeout); }
test('serializes requests and preserves UTF-8 split inside a code point', async () => {
  const client = bridge();
  try {
    const text = '熊猫 O\'Reilly "中文"\n${literal} 🐼';
    const results = await Promise.all([client.request('echo', { text }), client.request('echo', { text: 'second' })]);
    assert.deepEqual(results, [{ text }, { text: 'second' }]);
  } finally { await client.dispose(); }
});
test('a recoverable backend error preserves its code without killing the connection', async () => {
  const client = bridge();
  try { await assert.rejects(client.request('failure'), error => error instanceof BridgeError && error.code === 'STALE_SNAPSHOT'); assert.deepEqual(await client.request('echo', { ok: true }), { ok: true }); }
  finally { await client.dispose(); }
});
for (const method of ['invalid', 'mismatch', 'exit']) test(`protocol failure ${method} ends the session`, async () => {
  const client = bridge();
  try { await assert.rejects(client.request(method)); await assert.rejects(client.request('echo')); }
  finally { await client.dispose(); }
});
test('timeout and explicit stop reject requests without replaying them', async () => {
  const timed = bridge(120);
  try { await assert.rejects(timed.request('wait'), /执行结果不确定/); await assert.rejects(timed.request('echo')); }
  finally { await timed.dispose(); }
  const stopped = bridge();
  const request = stopped.request('wait');
  const rejected = assert.rejects(request);
  await stopped.dispose(); await rejected;
});
test('the exact request byte limit excludes the separator and an oversized request leaves the bridge usable', async () => {
  const client = bridge();
  try {
    const prefix = '熊';
    const fixedBytes = Buffer.byteLength(JSON.stringify({ id: 1, method: 'echo', params: { text: prefix } }));
    const text = prefix + 'x'.repeat(64 * 1024 - fixedBytes);
    assert.deepEqual(await client.request('echo', { text }), { text });
    await assert.rejects(client.request('echo', { text: text + 'x' }), /64 KiB/);
    assert.deepEqual(await client.request('echo', { ok: true }), { ok: true });
  }
  finally { await client.dispose(); }
});
test('counts bytes per response without charging the newline to the exact response limit', async () => {
  const client = bridge(10000);
  try {
    const response = await client.request('large-response') as string;
    assert.equal(Buffer.byteLength(JSON.stringify({ id: 1, result: response })), MAX_BRIDGE_RESPONSE_BYTES);
    assert.deepEqual(await client.request('echo', { next: true }), { next: true });
    await assert.rejects(client.request('large-response', { overLimit: true }), /32 MiB/);
    await assert.rejects(client.request('echo'), /32 MiB/);
  } finally { await client.dispose(); }
});
test('a real bridge timeout clears session state, retains steps and permits direct reconnect', async () => {
  const client = bridge(400), replacement = bridge();
  const session = new RecorderSession(() => {});
  const connection = { deviceId: 'device', appId: 'org.example.app', abilityName: 'EntryAbility', artifactsDir: 'C:\\test-artifacts' };
  try {
    await session.connect(client, connection);
    await session.action({ type: 'back' });
    assert.ok(session.state.snapshot);
    await assert.rejects(client.request('failure'), BridgeError);
    assert.equal(session.state.connected, true, 'recoverable errors do not terminate a session');
    await assert.rejects(client.request('wait'), /超时/);
    assert.equal(session.state.connected, false);
    assert.equal(session.state.snapshot, null);
    assert.equal(session.state.busy, false);
    assert.deepEqual(session.state.steps, ['- back']);
    await session.connect(replacement, connection);
    assert.equal(session.state.connected, true);
    assert.ok(session.state.snapshot);
    assert.deepEqual(session.state.steps, ['- back']);
  } finally { await session.stop(); await client.dispose(); await replacement.dispose(); }
});

test('concurrent disposals wait for the same bridge shutdown', async () => {
  const client = bridge();
  await client.request('echo', { ready: true });
  const order: string[] = [];
  const first = client.dispose().then(() => { order.push('first'); });
  const second = client.dispose().then(() => { order.push('second'); });
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first', 'second']);
});

test('a bridge that stays alive after stdin closes is gone when disposal finishes', async () => {
  const program = `
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      process.stdout.write(JSON.stringify({ id: JSON.parse(line).id, result: process.pid }) + '\\n');
    });
    setInterval(() => {}, 1000);
  `;
  const client = new BridgeClient({ executable: process.execPath, args: ['-e', program], cwd: process.cwd(), env: process.env }, () => {});
  try {
    const pid = await client.request('pid');
    assert.equal(typeof pid, 'number');
    await Promise.all([client.dispose(), client.dispose()]);
    assert.throws(() => process.kill(Number(pid), 0), (error: NodeJS.ErrnoException) => error.code === 'ESRCH');
  } finally { await client.dispose(); }
});
