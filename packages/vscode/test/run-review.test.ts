import { test, TestContext } from 'node:test';
import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { TraceHistory } from '../src/trace-history';
import { changedInputs, failureSelection, historyAttempt, historyNames, reviewRun, selectEntries } from '../src/run-review';
import { replayFileHash } from '../src/replay-evidence';
import type { ImpactSuite } from '../src/flow-impact';

function suite(): ImpactSuite {
  return { suite: 'suite', inputs: ['suite/a.yaml', 'suite/b.yaml'], config: null, status: 'exact', reasons: [],
    entries: ['suite/a.yaml', 'suite/b.yaml'].map(file => ({ file, affected: false, ordered: false,
      recording: false, truncated: false, paths: [], direct: false })) };
}

test('selecting all uses the original suite and a subset never widens silently', () => {
  const original = suite();
  assert.deepEqual(selectEntries(original, ['suite/b.yaml', 'suite/a.yaml']).files, ['suite']);
  assert.deepEqual(selectEntries(original, ['suite/b.yaml']).files, ['suite/b.yaml']);
  for (const invalid of [[], ['suite/other.yaml']]) assert.throws(() => selectEntries(original, invalid));
  original.config = 'suite/config.yml';
  assert.throws(() => selectEntries(original, ['suite/a.yaml']));
  original.config = null;
  original.entries[1].ordered = true;
  assert.throws(() => selectEntries(original, ['suite/a.yaml']));
  original.entries[1].ordered = false;
  original.status = 'full';
  assert.throws(() => selectEntries(original, ['suite/a.yaml']));
  original.status = 'blocked';
  assert.throws(() => selectEntries(original, ['suite/a.yaml', 'suite/b.yaml']));
});

const hash = (s: string) => replayFileHash(Buffer.from(s));

async function fixture(t: TestContext, status = 'failed', receipt = 'confirmed', passed: boolean | null = false, outcome: string | null = 'Failed', indexStatus = 'failed', clean = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-review-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const name = 'replay-2026-01-27T14-03-09-100Z-' + randomUUID();
  const runId = randomUUID(), attemptId = randomUUID(), stepId = randomUUID(), id = randomUUID();
  const artifacts = path.join(root, 'artifacts', 'recorder', name);
  const dir = path.join(artifacts, 'agent', 'runs', runId, attemptId);
  const file = path.join(root, 'suite/a.yaml'), other = path.join(root, 'suite/b.yaml');
  await fs.mkdir(path.dirname(file));
  await fs.mkdir(path.join(dir, 'flows/a'), { recursive: true });
  const source = 'appId: test.demo\n---\n- assertTrue: false\n';
  await fs.writeFile(file, source);
  await fs.writeFile(other, source);
  const input = JSON.stringify({ deviceId: 'emulator', request: { sources: [{
    path: path.dirname(file), files: [file, other].map(f => ({ path: f, sha256: hash(source) })),
  }] } });
  const envelope = (kind: string, data: object) => JSON.stringify({
    protocol: 'maestro.harmonyos.agent', schemaVersion: 1, kind, data: { runId, attemptId, ...data },
  });
  const trace = [{ protocol: 'maestro.harmonyos.retry-trace', schemaVersion: 2, event: 'traceStarted',
    runId, attemptId, flowPath: file, flowSha256: hash(source), flowExecutionId: id },
  { event: 'stepStarted', stepId, executionSequence: 0, sequence: 0, flowExecutionId: id,
    sourceIdentity: file, sourceSha256: hash(source), sourcePath: 'sources/'+hash(source)+'.yaml', sourceOrigin: 'yaml', sourceOffset: source.indexOf('assertTrue'),
    commandName: 'AssertConditionCommand' },
  { event: outcome === null ? 'stepInterrupted' : 'stepFinished', stepId, executionSequence: 0, outcome, sequence: 1, flowExecutionId: id },
  { event: 'flowFinished', success: passed, sequence: 2, flowExecutionId: id },
  { event: 'traceCompleted', expectedEventCount: 4, sequence: 3, flowExecutionId: id }].map(e => JSON.stringify(e)).join('\n');
  const transport = 'step=0 input=1 kind=TAP hdc=requested\nstep=0 input=1 kind=TAP receipt=' + receipt + '\n';
  const evidence = [['flows/a/retry-trace.jsonl', trace], ['transport-' + stepId + '.log', transport]];
  for (const [name, content] of evidence) await fs.writeFile(path.join(dir, name), content);
  const entries = [{ stepId, status: indexStatus, evidence: evidence.map(([file, content]) => ({
    kind: 'log', path: file, state: 'available', sha256: hash(content),
  })) }];
  const result = envelope('runResult', { status, deviceId: 'emulator', error: clean ? null : { code: 'ASSERTION_FAILED' },
    failedStepId: clean ? null : stepId, cleanup: { state: 'complete', errors: [] }, input: { path: 'input.json', sha256: hash(input) } });
  const files = [['result.json', result], ['input.json', input], ['evidence-index.json', envelope('evidenceIndex', { entries })]];
  for (const [name, content] of files) await fs.writeFile(path.join(dir, name), content);
  await fs.writeFile(path.join(dir, 'agent-manifest.json'), JSON.stringify({ runId, attemptId, schemaVersion: 1,
    files: files.map(([file, content]) => ({ path: file, sha256: hash(content) })) }));
  const exit = path.join(artifacts, 'editor-exit.json');
  await fs.writeFile(exit, JSON.stringify({ runId, attemptId, schemaVersion: 1, exitCode: status === 'passed' ? 0 : 1 }));
  const marker = path.join(artifacts, 'agent', attemptId + '.released');
  await fs.writeFile(marker, '');
  const attempt = await historyAttempt(root, name);
  return { root, attempt, marker, exit, file, name, stepId };
}

test('history view binds a step to the sealed attempt, never exposes a replay action or opens an arbitrary path', async t => {
  const { root, name, attempt, stepId } = await fixture(t);
  const store = new TraceHistory();
  assert.deepEqual((await store.list(root)).names,[name]);
  await assert.rejects(store.open(root, '../'+name, () => true), /刷新历史/);
  assert.equal(await store.open(root, name, () => false),false);
  assert.equal(store.active,false);
  assert.equal(await store.open(root, name, () => true),true);
  const { run, canExportEvidence } = store.presentation();
  assert.ok(run?.archived && !canExportEvidence);
  assert.equal(run.progress.steps.length,1);
  assert.ok(!JSON.stringify(run).includes(path.basename(root)));
  assert.equal(await store.evidence('stale',stepId),undefined);
  assert.equal(await store.evidence(run.id,randomUUID()),undefined);
  const item = await store.evidence(run.id,stepId);
  assert.deepEqual(item?.links,[]);
  assert.ok(!item?.failureDebug || !('line' in item.failureDebug));
  await fs.appendFile(path.join(attempt.attemptDir,'evidence-index.json'),' ');
  await assert.rejects(store.evidence(run.id,stepId),/变化/);
  store.clear();
  assert.equal(await store.evidence(run.id,stepId),undefined);
  assert.deepEqual(store.presentation(),{});
});

test('debugging a completed step is a separate path and requires completion, release, exit and input receipts', async t => {
  const { root, attempt, stepId, marker } = await fixture(t,'passed','confirmed',true,'Completed','passed',true);
  const review = () => reviewRun(root,attempt,stepId,{ completed:true });
  assert.equal((await reviewRun(root,attempt,stepId)).debugPath,undefined);
  const plan = await review();
  assert.equal(plan.reason,undefined);
  assert.equal(plan.debugPath?.length,1);
  assert.equal((await reviewRun(root,attempt,randomUUID(),{ completed:true })).debugPath,undefined);
  await fs.unlink(marker);
  assert.match((await review()).reason!,/释放/);
  for (const [outcome, receipt] of [['Completed','unknown'], ['Failed','confirmed'], ['Skipped','confirmed']]) {
    const other = await fixture(t,'passed',receipt,true,outcome,'passed',true);
    const result = await reviewRun(other.root,other.attempt,other.stepId,{ completed:true });
    assert.ok(result.reason);
  }
});

test('failure debug prefix requires the actual failed step and a verified trace', async t => {
  const { root, attempt, file, stepId } = await fixture(t);
  const verified = await reviewRun(root, attempt, stepId);
  assert.equal(verified.reason, undefined);
  assert.equal(verified.debugPath?.length, 1);
  assert.equal(verified.debugPath?.[0].file, file);
  assert.equal(verified.debugPath?.[0].command, 'AssertConditionCommand');
  assert.equal((await reviewRun(root, attempt, randomUUID())).debugPath, undefined);
  await fs.appendFile(path.join(attempt.attemptDir, 'flows/a/retry-trace.jsonl'), ' ');
  await assert.rejects(reviewRun(root, attempt, stepId));
});

test('review ties evidence to a single entry and schedules only the newly selected workspace file', async t => {
  const { root, attempt, file, name, stepId } = await fixture(t);
  assert.deepEqual(await historyNames(root), [name]);
  const r = await reviewRun(root, attempt);
  assert.equal(r.reason, undefined);
  assert.equal(r.flows[0].step, stepId);
  const selected = failureSelection(root, [suite()], r, 'suite/a.yaml');
  assert.deepEqual(selected.files, ['suite/a.yaml']);
  assert.deepEqual(await changedInputs(root, selected, r), []);
  await fs.appendFile(file, '# edited\n');
  assert.deepEqual(await changedInputs(root, selected, r), ['suite/a.yaml']);
  assert.throws(() => failureSelection(root, [suite()], r, 'suite/b.yaml'));
  assert.throws(() => failureSelection(root, [suite(), suite()], r, 'suite/a.yaml'));
  assert.throws(() => failureSelection(root, [{ ...suite(), config: 'suite/config.yml' }], r, 'suite/a.yaml'));
  await assert.rejects(historyAttempt(root, '../' + name));
});

test('history rejects missing release markers, conflicting exit status and modified evidence', async t => {
  const { root, marker, exit, attempt } = await fixture(t);
  await fs.unlink(marker);
  assert.equal((await reviewRun(root, attempt)).released, false);
  await fs.writeFile(marker, '');
  const data = JSON.parse(await fs.readFile(exit, 'utf8'));
  await fs.writeFile(exit, JSON.stringify({ ...data, exitCode: 0 }));
  assert.equal((await reviewRun(root, attempt)).status, 'unknown');
  await fs.unlink(exit);
  assert.match((await reviewRun(root, attempt)).reason!, /退出码/);
  await fs.appendFile(path.join(attempt.attemptDir, 'flows/a/retry-trace.jsonl'), ' ');
  await assert.rejects(reviewRun(root, attempt));
});

test('a recovered retry, cancellation, unknown result or missing action receipt cannot be scheduled', async t => {
  for (const [status, receipt, passed] of [
    ['passed', 'confirmed', true], ['failed', 'confirmed', true], ['cancelled', 'confirmed', false],
    ['unknown', 'confirmed', false], ['failed', 'unknown', false],
  ] as const) {
    const { root, attempt } = await fixture(t, status, receipt, passed);
    const r = await reviewRun(root, attempt);
    assert.ok(r.reason);
    assert.throws(() => failureSelection(root, [suite()], r, 'suite/a.yaml'));
  }
});

test('cancelled traces with null success are readable and never claimed as failed', async t => {
  const { root, attempt } = await fixture(t, 'cancelled', 'confirmed', null, null, 'cancelled');
  const r = await reviewRun(root, attempt);
  assert.equal(r.status, 'cancelled');
  assert.equal(r.flows[0].passed, null);
  assert.equal(r.flows[0].step, undefined);
  assert.throws(() => failureSelection(root, [suite()], r, 'suite/a.yaml'));
});

test('a successful step cannot be promoted to a failure by a conflicting result or index', async t => {
  for (const [outcome, indexStatus] of [['Completed', 'failed'], ['Failed', 'unknown'], ['Failed', 'passed']]) {
    const { root, attempt } = await fixture(t, 'failed', 'confirmed', false, outcome, indexStatus);
    const r = await reviewRun(root, attempt);
    assert.ok(r.reason);
    assert.throws(() => failureSelection(root, [suite()], r, 'suite/a.yaml'));
  }
});
