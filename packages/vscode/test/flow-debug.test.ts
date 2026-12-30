import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test, TestContext } from 'node:test';
import { FlowDebug, debugWatches } from '../src/flow-debug';
import { documentFileKey } from '../src/file-path';
import { replayFileHash } from '../src/replay-evidence';

async function setup(t: TestContext, entry = true, pathToFailure = false) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-debug-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'main.yaml'), child = path.join(folder, '子流程.yaml');
  const bytes = Buffer.from('appId: demo\n---\n- runFlow: child.yaml\n- tapOn: text\n');
  await Promise.all([file, child].map(f => fs.writeFile(f, bytes)));
  const paused = new EventTarget(), failures: string[] = [];
  const debug = new FlowDebug({ dirty: () => false, source() {}, stopped() { paused.dispatchEvent(new Event('stop')); },
    failed(message) { failures.push(message); } }, ['CITY'], entry);
  t.after(() => debug.dispose());
  if (pathToFailure) {
    const hash = replayFileHash(bytes), command = 'TapOnElementCommand';
    debug.stopBeforeFailure([{ file, hash, command, line: 3 }, { file: child, hash, command, line: 4 },
      { file: child, hash, command, line: 4 }]);
  }
  const { port, token } = await debug.listen();
  const stranger = net.connect(port, '127.0.0.1');
  stranger.write('{"type":"hello","protocol":1,"token":"wrong"}\n');
  await once(stranger, 'close');
  const client = net.connect(port, '127.0.0.1');
  client.setTimeout(5000, () => client.destroy());
  t.after(() => { client.destroy(); });
  const incoming = createInterface({ input: client })[Symbol.asyncIterator]();
  const send = (value: object) => client.write(JSON.stringify(value) + '\n');
  const read = async () => JSON.parse((await incoming.next()).value);
  send({ type: 'hello', protocol: 1, token });
  assert.deepEqual(await read(), { type: 'ready', variables: ['CITY'] });
  for (const [i, name] of [file, child].entries()) {
    send({ type: 'source', id: i + 1, path: name, hash: replayFileHash(bytes), lines: [3, 4] });
  }
  function step(seq: number, line: number, nested = false) {
    const frames = [{ source: nested ? 2 : 1, line, command: 'TapOnElementCommand' }];
    if (nested) frames.push({ source: 1, line: 3, command: 'RunFlowCommand' });
    send({ type: 'step', seq, frames });
  }
  async function stop(seq: number, reason: string) {
    assert.deepEqual(await read(), { type: 'pause', seq });
    const reached = once(paused, 'stop', { signal: AbortSignal.timeout(3000) });
    send({ type: 'paused', seq, variables: { CITY: 'Paris' } });
    await reached;
    assert.equal(debug.paused?.reason, reason);
    assert.equal(debug.paused?.variables.CITY, 'Paris');
  }
  return { debug, child, file, step, stop, send, read, bytes, failures, client };
}

test('failure replay stops only on the failed occurrence and keeps manual breakpoints', async t => {
  const { debug, file, step, stop, read } = await setup(t, true, true);
  assert.throws(() => debug.stopBeforeFailure([]));
  debug.setBreakpoints(await documentFileKey(file), [3]);
  step(1, 3);
  await stop(1, 'breakpoint');
  await debug.resume('continue');
  assert.deepEqual(await read(), { type: 'run', seq: 1 });
  step(2, 4, true);
  assert.deepEqual(await read(), { type: 'run', seq: 2 });
  assert.equal(debug.targetPending, true);
  step(3, 4, true);
  await stop(3, 'breakpoint');
  assert.equal(debug.targetPending, false);
  await debug.resume('continue');
  assert.deepEqual(await read(), { type: 'run', seq: 3 });
  step(4, 4, true);
  assert.deepEqual(await read(), { type: 'run', seq: 4 });
  step(5, 3);
  await stop(5, 'breakpoint');
});

test('a changed failure path never grants permission to execute the unexpected command', async t => {
  const { step, read, failures, client, debug } = await setup(t, true, true);
  step(1, 3);
  assert.deepEqual(await read(), { type: 'run', seq: 1 });
  const end = once(client, 'close');
  step(2, 4, false);
  await end;
  assert.match(failures[0], /路径与失败记录不一致/);
  assert.equal(debug.failureReason, failures[0]);
});

test('actual step instances support step into, over, out and live child breakpoints', async t => {
  const { debug, child, step, stop, read } = await setup(t);
  step(1, 3);
  await stop(1, 'entry');
  await debug.resume('stepIn');
  assert.deepEqual(await read(), { type: 'run', seq: 1 });
  step(2, 3, true);
  await stop(2, 'step');
  assert.equal(debug.paused?.frames[0].source.file, child);
  const key = await documentFileKey(child);
  debug.setBreakpoints(key, [3]);
  await debug.resume('stepOut');
  assert.equal((await read()).seq, 2);
  step(3, 3, true);
  await stop(3, 'breakpoint');
  debug.setBreakpoints(key, []);
  await debug.resume('stepOut');
  assert.equal((await read()).seq, 3);
  step(4, 4, true);
  assert.deepEqual(await read(), { type: 'run', seq: 4 });
  step(5, 3);
  await stop(5, 'step');
  await debug.resume('next');
  assert.equal((await read()).seq, 5);
  step(6, 3, true);
  assert.deepEqual(await read(), { type: 'run', seq: 6 });
  step(7, 4);
  await stop(7, 'step');
  debug.stop();
  assert.equal(debug.paused, undefined);
});

test('pause waits for a boundary and resume refuses a changed subflow', async t => {
  const { debug, child, step, stop, read, bytes, failures } = await setup(t, false);
  step(1, 3);
  assert.deepEqual(await read(), { type: 'run', seq: 1 });
  debug.requestPause();
  step(2, 4);
  await stop(2, 'pause');
  await fs.appendFile(child, '# changed');
  await assert.rejects(debug.resume('continue'), /已更改/);
  assert.equal(debug.paused?.seq, 2);
  await fs.writeFile(child, bytes);
  const resumed = await Promise.allSettled([debug.resume('continue'), debug.resume('continue')]);
  assert.deepEqual(resumed.map(r => r.status), ['fulfilled', 'rejected']);
  assert.deepEqual(await read(), { type: 'run', seq: 2 });
  assert.equal(debug.paused, undefined);
  assert.deepEqual(failures, []);
});

test('unknown sequence numbers cannot authorize an action and watches cannot evaluate code', async t => {
  const { step, client, failures } = await setup(t);
  const closed = once(client, 'close');
  step(2, 3);
  await closed;
  assert.equal(failures.length, 1);
  assert.deepEqual(debugWatches(['output.count', 'page', 'page']), ['output.count', 'page']);
  for (const invalid of [['x++'], ['output.x.y'], ['x()'], new Array(33).fill('ok'), [null]]) {
    assert.throws(() => debugWatches(invalid), /debugVariables/);
  }
});
