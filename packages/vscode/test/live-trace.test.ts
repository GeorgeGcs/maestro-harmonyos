import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { LiveTrace } from '../src/live-trace';

test('drops an old cursor and running steps when a trace is truncated or replaced', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-live-reset-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runId = randomUUID(), attemptId = randomUUID(), flowId = randomUUID();
  const attempt = path.join(root, runId, attemptId);
  const directory = path.join(attempt, 'flows', 'sample');
  const file = path.join(directory, 'retry-trace.jsonl');
  await fs.mkdir(directory, { recursive: true });
  const line = (value: object) => JSON.stringify(value) + '\n';
  const header = (flowExecutionId: string, flowPath: string) => line({
    event: 'traceStarted', protocol: 'maestro.harmonyos.retry-trace', schemaVersion: 2, runId, attemptId, flowExecutionId, flowPath,
  });
  const finished = line({ event: 'flowFinished', flowExecutionId: flowId, sequence: 0, success: true });
  const first = header(flowId, 'sample.yaml');
  await fs.writeFile(file, first + line({
    event: 'stepStarted', flowExecutionId: flowId, sequence: 0,
    stepId: randomUUID(), executionSequence: 0, commandName: 'RunFlowCommand',
  }) + ' '.repeat(8192));
  const trace = new LiveTrace(attempt);
  assert.equal((await trace.read()).steps.length, 1);

  const before = await fs.stat(file);
  await fs.writeFile(file, first + finished + '\t'.repeat(16384));
  const regrown = await fs.stat(file);
  assert.equal(regrown.ino, before.ino);
  assert.ok(regrown.size > before.size);
  const rewritten = await trace.read();
  assert.deepEqual(rewritten.flows, [{ name: 'sample.yaml', state: '通过', subflows: [] }]);
  assert.equal(rewritten.steps.length, 0);

  await fs.writeFile(file, first + finished);
  const reset = await trace.read();
  assert.deepEqual(reset.flows, [{ name: 'sample.yaml', state: '通过', subflows: [] }]);
  assert.equal(reset.steps.length, 0);

  const replacement = path.join(directory, 'replacement');
  await fs.writeFile(replacement, header(randomUUID(), 'new-flow.yaml') + ' '.repeat(8192));
  await fs.rename(replacement, file);
  const replaced = await trace.read();
  assert.deepEqual(replaced.flows, [{ name: 'new-flow.yaml', state: '运行中', subflows: [] }]);
  assert.equal(replaced.steps.length, 0);
});

test('live trace waits for a complete line and keeps repeated child calls separate', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-live-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runId = randomUUID(), attemptId = randomUUID(), flowExecutionId = randomUUID();
  const attemptDir = path.join(root, runId, attemptId);
  const directory = path.join(attemptDir, 'flows', 'dated', 'main');
  await fs.mkdir(directory, { recursive: true });
  const tracePath = path.join(directory, 'retry-trace.jsonl');
  const header = { protocol: 'maestro.harmonyos.retry-trace', schemaVersion: 2, runId, attemptId, flowExecutionId,
    event: 'traceStarted', flowPath: path.join(root, 'main.yaml') };
  await fs.writeFile(tracePath, JSON.stringify(header) + '\n');
  const trace = new LiveTrace(attemptDir);
  let number = 0;
  const line = (data: object) => JSON.stringify({ ...data, sequence: number++, flowExecutionId });
  async function append(...events: string[]) { await fs.appendFile(tracePath, events.join('\n') + '\n'); }
  const sha = '0'.repeat(64);
  const start = (stepId: string, executionSequence: number, file: string, parent?: number) =>
    line({ event: 'stepStarted', stepId, executionSequence, commandName: parent === undefined ? 'RunFlowCommand' : 'TapOnElementCommand',
      parentExecutionSequence: parent, flowScopeOwner: parent, sourcePath: `sources/${sha}.yaml`, sourceSha256: sha,
      sourceIdentity: path.join(root, file), sourceOffset: 3 });
  const finish = (stepId: string, executionSequence: number, outcome: string) =>
    line({ event: 'stepFinished', stepId, executionSequence, outcome, error: outcome === 'Failed' ? '错'.repeat(105000) : undefined });
  const callA = randomUUID(), stepA = randomUUID(), callB = randomUUID(), stepB = randomUUID();
  await append(start(callA, 0, 'main.yaml'));
  const complete = start(stepA, 1, '子.yaml', 0);
  const bytes = Buffer.from(complete);
  const cut = bytes.indexOf(Buffer.from('子')) + 1;
  await fs.appendFile(tracePath, bytes.subarray(0, cut));
  assert.equal((await trace.read()).current?.id, callA);
  await fs.appendFile(tracePath, Buffer.concat([bytes.subarray(cut), Buffer.from('\n')]));
  const during = await trace.read();
  assert.equal(during.current?.id, stepA);
  assert.equal(during.flows[0].subflows[0].child, '子.yaml');
  await append(finish(stepA, 1, 'Completed'), finish(callA, 0, 'Completed'),
    start(callB, 2, 'main.yaml'), start(stepB, 3, '子.yaml', 2), finish(stepB, 3, 'Failed'), finish(callB, 2, 'Failed'),
    line({ event: 'flowFinished', success: false }));
  const after = await trace.read();
  assert.deepEqual(after.flows[0].subflows.map(step => [step.id, step.state]), [[callA, '通过'], [callB, '失败']]);
  assert.equal(during.current.state, '运行中');
  assert.equal(after.flows[0].state, '失败');
  assert.equal(after.current, undefined);
  assert.equal(trace.failureStep(callB), stepB);
});

test('new activity in an earlier discovered flow heads the recent list', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-suite-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runId = randomUUID(), attemptId = randomUUID();
  const attempt = path.join(root, runId, attemptId);
  const trace = new LiveTrace(attempt);
  async function addFlow(name: string) {
    const dir = path.join(attempt, 'flows', name);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'retry-trace.jsonl'), flowExecutionId = randomUUID();
    const header = { protocol: 'maestro.harmonyos.retry-trace', schemaVersion: 2, event: 'traceStarted',
      runId, attemptId, flowExecutionId, flowPath: name };
    await fs.writeFile(file, JSON.stringify(header) + '\n');
    let sequence = 0;
    return async (commandName: string) => {
      const start = { event: 'stepStarted', flowExecutionId, stepId: randomUUID(), executionSequence: sequence, sequence: sequence++, commandName };
      await fs.appendFile(file, JSON.stringify(start) + '\n');
    };
  }
  const one = await addFlow('first');
  await one('before'); await trace.read();
  const two = await addFlow('second');
  await two('middle'); await trace.read();
  await one('after');
  assert.deepEqual((await trace.read()).steps.map(step => step.command), ['after', 'middle', 'before']);
});

test('a finished loop exposes every occurrence past the 200-row live window, with a bounded fallback', () => {
  const trace = new LiveTrace('ignored'), file = path.resolve('nested.yaml');
  const add = (count: number) => {
    const events = Array.from({ length: count }, (_, n) => {
      const row = { commandName:'TapOnElementCommand', executionSequence:n, stepId:randomUUID(),
        sourceIdentity:file, sourcePath:'sources/'+'1'.repeat(64)+'.yaml', sourceSha256:'1'.repeat(64),sourceOffset:42 };
      return [{...row,event:'stepStarted'}, {...row,event:'stepFinished',outcome:'Completed'}];
    }).flat();
    trace.loadSealed(randomUUID(),file,events);
  };
  add(231);
  assert.equal(trace.snapshot(false).steps.length,200);
  assert.equal(trace.snapshot(true).steps.length,231);
  assert.equal(trace.snapshot(true).steps.at(-1)?.sequence,0);
  assert.equal(trace.snapshot(true).limited,false);
  add(4096);
  assert.equal(trace.snapshot(true).limited,true);
  assert.equal(trace.snapshot(true).steps.length,200);
});
