import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hash } from '../validation/io.mjs';
import { compareBatch, loadBatch, validateBatch } from '../shards/results.mjs';
import { renderReview } from '../shards/report-view.mjs';
import { analyzeSeries, distribution, launchStats } from '../shards/series.mjs';
import { markdown, run as runSeries } from '../shard-series.mjs';
import { bind } from '../shard-context.mjs';
import { run, writeReview } from '../shard-report.mjs';

function batch(groups = [['login.yaml'], ['cart.yaml']], mode = 'split') {
  const count = new Set(groups.flat()).size;
  return {
    protocol: 'maestro.harmonyos.shard-result', schemaVersion: 1, status: 'passed', elapsedMs: 700,
    plan: {
      protocol: 'maestro.harmonyos.shard-plan', schemaVersion: 1, mode, selection: 'all', total: count,
      selected: count, git: null, reasons: [],
      shards: groups.map((files, i) => ({ index: i + 1, estimatedMs: 400 * files.length,
        entries: files.map(file => ({ file, sha256: hash(file), estimatedMs: 400, timed: true, pinned: false, unresolved: false, dependenciesSha256: null })) })),
    },
    shards: groups.map((files, i) => ({ index: i + 1, status: 'passed', released: true, reason: null,
      attempt: ['shard-' + (i + 1), 'agent', 'runs', randomUUID(), randomUUID()].join('/'),
      readyMs: 10 + 10 * i, startMs: 20, runMs: 600, finishedMs: 675,
      flows: files.map(file => ({ file, status: 'passed', elapsedMs: 200 })) })),
  };
}

function fail(raw, i = 0, j = 0) {
  raw.status = raw.shards[i].status = raw.shards[i].flows[j].status = 'failed';
  raw.shards[i].reason = 'ASSERTION_FAILED';
  return raw;
}

test('split comparisons follow the Flow after rebalancing and exclude edited samples', () => {
  const old = batch([['cart.yaml', 'login.yaml']]);
  old.elapsedMs = 1045;
  const fresh = batch();
  fresh.shards[0].flows[0].elapsedMs = 144;
  const compare = () => compareBatch(validateBatch(fresh), validateBatch(old));
  assert.equal(compare().baseline.deltaMs, -345);
  assert.deepEqual(compare().rows.map(f => f.deltaMs), [-56, 0]);
  assert.equal(compare().rows[1].previousIndex, 1);
  fail(fresh);
  assert.equal(compare().rows[0].change, 'regression');
  assert.equal(compare().baseline.deltaMs, null);
  assert.equal(compareBatch(validateBatch(old), validateBatch(fresh)).rows[1].change, 'recovered');
  old.plan.shards[0].entries[1].sha256 = hash('modified');
  assert.equal(compare().rows[0].change, 'edited');
  const diff = compareBatch(validateBatch(batch([['other.yaml']])), validateBatch(old));
  assert.equal(diff.removed.length, 2);
  assert.equal(diff.rows[0].change, 'added');
});

test('a changed or unresolved dependency invalidates timing comparisons, even when the top file is identical', () => {
  const prior = validateBatch(batch());
  const fresh = batch();
  Object.assign(fresh.plan.shards[0].entries[0], { dependenciesSha256: hash('child-2') });
  Object.assign(fresh.plan.shards[1].entries[0], { unresolved: true, timed: false });
  const review = compareBatch(validateBatch(fresh), prior);
  assert.deepEqual(review.rows.map(r => r.change), ['dependencies', 'unresolved']);
  assert.ok(review.rows.every(r => r.deltaMs === null));
  assert.equal(review.baseline.deltaMs, null);
  assert.match(renderReview(review), /依赖已改/);
  fresh.plan.shards[1].entries[0].timed = true;
  assert.throws(() => validateBatch(fresh), /estimate/);
});

test('replicas compare exclusively within their device position and mode', () => {
  const shared = batch([['app.yaml'], ['app.yaml']], 'all');
  const prior = fail(structuredClone(shared), 1);
  assert.deepEqual(compareBatch(validateBatch(shared), validateBatch(prior)).rows.map(r => r.change), ['same', 'recovered']);
  for (const input of [batch([['app.yaml']], 'all'), batch()]) {
    assert.equal(compareBatch(validateBatch(input), validateBatch(prior)).baseline.comparable, false);
  }
  shared.plan.shards[1].entries[0].sha256 = hash('other');
  assert.throws(() => validateBatch(shared), /replicas/);
});

test('rejects misleading counts, out-of-order receipts, reused attempts and incomplete cleanup', () => {
  const edits = [
    raw => raw.shards.reverse(),
    raw => { raw.shards[1].released = false; },
    raw => { raw.shards[1].attempt = raw.shards[0].attempt.replace('shard-1', 'shard-2'); },
    raw => { raw.shards[0].attempt = '../agent/runs/' + randomUUID() + '/' + randomUUID(); },
    raw => { raw.shards[0].startMs = 9; },
    raw => { raw.shards[0].finishedMs = 701; },
    raw => { raw.shards[0].flows[0].status = 'failed'; },
    raw => { raw.plan.shards[1].entries[0].estimatedMs = 10; },
    raw => { delete raw.plan.shards[0].entries[0].dependenciesSha256; },
    raw => { delete raw.plan.shards[0].entries[0].unresolved; },
    raw => { raw.plan.shards[0].entries[0].unresolved = true; },
    raw => { raw.plan.shards[0].entries[0].file = raw.shards[0].flows[0].file = '../x.yaml'; },
    raw => { raw.plan.total = raw.plan.selected = 5; },
    raw => { raw.status = 'failed'; },
    raw => { raw.plan.mode = 'all'; },
    raw => { raw.plan.shards[0].entries[0].file = raw.shards[0].flows[0].file = 'cart.yaml'; },
  ];
  for (const edit of edits) {
    const raw = batch();
    edit(raw);
    assert.throws(() => validateBatch(raw), /Invalid batch/, String(edit));
  }
});

async function directory(t) {
  const base = await fs.mkdtemp(path.join(tmpdir(), 'harmonyos-split-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  return base;
}

async function createFixture(t, sameDevice = false, options = {}) {
  const root = await directory(t);
  const raw = options.all ? batch([['app.yaml'], ['app.yaml']], 'all') : batch([['app.yaml', 'flow/app.yaml'], ['cart.yaml']]);
  if (!options.passed) fail(raw);
  if (options.elapsed) raw.elapsedMs = options.elapsed;
  if (options.dynamic) raw.plan.shards[0].entries[0] = { ...raw.plan.shards[0].entries[0], unresolved: true, timed: false };
  const input = path.join(root, 'summary.json');
  for (const shard of raw.shards) {
    const folder = path.join(root, shard.attempt);
    await fs.mkdir(folder, { recursive: true });
    const [runId, attemptId] = shard.attempt.split('/').slice(-2);
    const files = [];
    const save = async (name, content) => {
      const bytes = typeof content === 'string' ? content : JSON.stringify(content);
      await fs.writeFile(path.join(folder, name), bytes);
      const ref = { path: name, sha256: hash(bytes) };
      files.push(ref);
      return ref;
    };
    const deviceId = sameDevice ? 'private' : (options.device || 'private-') + shard.index;
    const document = (kind, data) => ({ protocol: 'maestro.harmonyos.agent', revision: 1, observedAt: '2026-11-20T08:12:00Z',
      schemaVersion: 1, kind, data: { runId, attemptId, ...data } });
    const sources = shard.flows.map(({ file }) => {
      const where = 'D:\\work\\' + file.replaceAll('/', '\\');
      return { path: where, files: [{ path: where, sha256: hash(file), content: file }] };
    });
    const snapshot = await save('input.json', { deviceId, request: { sources,
      configuration: { workspace: 'D:\\work', mode: raw.plan.mode, shard: shard.index,
        environment: { APP_PIN: options.setting || 'example-only' }, assignment: raw.plan.shards[shard.index - 1] } } });
    const xml = '<testsuites/>';
    await save('junit.xml', xml);
    await save('shard-manifest.json', { schemaVersion: 1, shard: shard.index,
      entries: [{ relativePath: 'junit.xml', sha256: hash(xml), sizeBytes: xml.length }],
      tests: shard.flows.map(f => ({ ...f, status: f.status === 'passed' ? 'SUCCESS' : 'ERROR' })) });
    const entries = [];
    if (options.traced) {
      for (const [i, flow] of shard.flows.entries()) {
        const flowExecutionId = randomUUID(), stepId = randomUUID();
        const sequence = { flowExecutionId, stepId, executionSequence: 0 };
        await fs.mkdir(path.join(folder, String(i)));
        const trace = await save(i + '/retry-trace.jsonl', [
          { protocol: 'maestro.harmonyos.retry-trace', schemaVersion: 2, event: 'traceStarted', runId, attemptId,
            flowExecutionId, flowPath: sources[i].path, flowSha256: hash(options.badBinding ? 'other' : flow.file) },
          { event: 'stepStarted', ...sequence, sequence: 0, elapsedNanos: 0,
              ...(options.conflictingRetry ? { retryContext: [{ tryNo: 2 }] } : {}) },
          { event: 'stepFinished', ...sequence, sequence: 1, elapsedNanos: 12e6,
            retryContext: options.retried === flow.file ? [{ tryNo: 2 }] : [] },
          ...options.incomplete ? [] : [{ event: 'traceCompleted', sequence: 2, flowExecutionId, expectedEventCount: 3 }],
        ].map(row => JSON.stringify(row)).join('\n') + '\n');
        const log = await save('transport-' + stepId + '.log', 'step=0 layout=1 rpc=ok\n');
        entries.push({ stepId, status: flow.status, source: null,
          evidence: [trace, log].map(item => ({ ...item, kind: 'log', state: 'available', phase: 'after' })) });
      }
    } else if (options.steps) {
      const flowExecutionId = randomUUID();
      const ids = shard.flows.map(() => randomUUID());
      const trace = await save('retry-trace.jsonl', [
        { protocol: 'maestro.harmonyos.retry-trace', schemaVersion: 2, event: 'traceStarted', runId, attemptId, flowExecutionId },
        ...ids.flatMap((stepId, i) => [
          { event: 'stepStarted', stepId, flowExecutionId, executionSequence: i, elapsedNanos: i * 100e6 },
          { event: 'stepFinished', stepId, flowExecutionId, executionSequence: i, elapsedNanos: i * 100e6 + 10e6,
            retryContext: options.retry ? [{ tryNo: 2 }] : [] },
        ]),
      ].map(item => JSON.stringify(item)).join('\n') + '\n');
      ids.forEach((stepId, i) => entries.push({ stepId, status: shard.flows[i].status,
        source: null, evidence: [{ ...trace, kind: 'log', state: 'available', phase: 'execution' }] }));
    }
    await save('evidence-index.json', document('evidenceIndex', { entries }));
    await save('result.json', document('runResult', { deviceId, input: snapshot, status: shard.status, failedStepId: null,
      cleanup: { state: 'complete', errors: [] }, artifacts: { evidenceIndexPath: 'evidence-index.json',
        junitPath: 'junit.xml', manifestPaths: ['agent-manifest.json', 'shard-manifest.json'] } }));
    await save('agent-manifest.json', { schemaVersion: 1, runId, attemptId, files });
  }
  raw.junitSha256 = hash('<aggregate/>');
  await fs.writeFile(path.join(root, 'junit.xml'), '<aggregate/>');
  await fs.writeFile(path.join(root, 'plan.json'), JSON.stringify(raw.plan));
  await fs.writeFile(input, JSON.stringify(raw));
  return { input, root, raw };
}

test('matches separate attempts, exact paths and per-test assertions against the archive', async t => {
  const { input, root, raw } = await createFixture(t);
  const report = await loadBatch(input, true);
  assert.equal(report.verified, true);
  assert.equal(report.totals.failed, 1);
  assert.doesNotMatch(JSON.stringify(report), /private-|agent\/runs|work\\/);
  for (const edit of [
    value => { value.shards[0].flows[1].status = 'failed'; value.shards[0].flows[0].status = 'passed'; },
    value => { value.shards[1].flows[0].elapsedMs += 1; },
    value => { value.plan.shards[0].entries[0].pinned = true; },
  ]) {
    const copy = structuredClone(raw);
    edit(copy);
    await fs.writeFile(input, JSON.stringify(copy));
    await assert.rejects(loadBatch(input, true), /observed outcome|plan copy/);
  }
  const wrong = structuredClone(raw);
  wrong.plan.shards[0].entries[0].dependenciesSha256 = hash('changed');
  await fs.writeFile(input, JSON.stringify(wrong));
  await fs.writeFile(path.join(root, 'plan.json'), JSON.stringify(wrong.plan));
  await assert.rejects(loadBatch(input, true), /input assignment/);
  await fs.writeFile(path.join(root, 'plan.json'), JSON.stringify(raw.plan));
  await fs.writeFile(input, JSON.stringify(raw));
  await fs.appendFile(path.join(root, raw.shards[0].attempt, 'junit.xml'), ' ');
  await assert.rejects(loadBatch(input, true), /attachment digest/);
  await fs.appendFile(path.join(root, 'junit.xml'), ' ');
  await assert.rejects(loadBatch(input, true), /combined JUnit/);
  const duplicate = await createFixture(t, true);
  await assert.rejects(loadBatch(duplicate.input, true), /session binding/);
});

test('verified comparisons preserve outcomes but exclude changed variables, replicas or repeated receipts', async t => {
  const pair = async (options, changed, reason, note) => {
    const input = (await createFixture(t, false, { passed: true, ...options })).input;
    const baseline = changed ? (await createFixture(t, false, { passed: true, ...options, ...changed })).input : input;
    const output = path.join(await directory(t), 'checked.html');
    const report = await writeReview({ input, baseline, output, verifyEvidence: true });
    assert.equal(report.baseline.excluded, reason);
    assert.equal(report.baseline.deltaMs, null);
    assert.ok(report.rows.every(row => row.deltaMs === null && row.previousStatus === 'passed'));
    const html = await fs.readFile(output, 'utf8');
    assert.match(html, note);
    assert.doesNotMatch(html + JSON.stringify(report), /private-|APP_PIN|example-only|do-not-export/);
  };
  await pair({}, null, 'REPEATED_RECEIPT', /同一次执行/);
  await pair({}, { setting: 'do-not-export' }, 'DIFFERENT_VARIABLES', /运行参数不同/);
  await pair({ all: true }, { device: 'another' }, 'DIFFERENT_REPLICAS', /复测设备或顺序不同/);
});

test('HTML is offline, escapes names and cannot overwrite the input or existing reports', async t => {
  const root = await directory(t), input = path.join(root, 'summary.json'), output = path.join(root, 'review.html');
  const value = fail(batch([['A <img onerror=run()>&.yaml']]));
  await fs.writeFile(input, JSON.stringify(value));
  assert.equal(await run(['--input', input, '--output', output, '--require-success']), 1);
  const html = await fs.readFile(output, 'utf8');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img onerror|agent\/runs|https?:\/\//);
  await assert.rejects(writeReview({ input, output }), /exist/i);
  await assert.rejects(writeReview({ input, output: input }), /exist/i);
  await fs.writeFile(input, '{"status":"passed",' + JSON.stringify(value).slice(1));
  await assert.rejects(loadBatch(input));
});

test('a stopped batch is never green, even with no failed assertions', async t => {
  const root = await directory(t), input = path.join(root, 'summary.json'), output = path.join(root, 'review.json');
  const value = batch();
  value.status = 'incomplete';
  const s = value.shards[0];
  Object.assign(s, { status: 'incomplete', reason: 'SESSION_FAILED', startMs: null, runMs: null,
    released: false, attempt: null, readyMs: null });
  Object.assign(s.flows[0], { status: 'not-run', elapsedMs: null });
  await fs.writeFile(input, JSON.stringify(value));
  assert.equal(await run(['--input', input, '--output', output, '--require-success']), 2);
  const review = JSON.parse(await fs.readFile(output, 'utf8'));
  assert.equal(review.current.totals['not-run'], 1);
  assert.match(renderReview(review), /SESSION_FAILED/);
  review.current.shards[0].reason = 'DEVICE_BUSY';
  assert.match(renderReview(review), /未取得会话/);
  assert.doesNotMatch(renderReview(review), /释放未确认/);
  review.current.shards[0].reason = 'INPUTS_CHANGED_DURING_RUN';
  assert.match(renderReview(review), /本轮不能用于耗时对照/);
});

test('multi-round timings use medians, keeping p95 out of small samples', () => {
  assert.equal(distribution([]), null);
  assert.deepEqual(distribution([500, 700, 100, 200]), { count: 4, medianMs: 350, minMs: 100, maxMs: 700, p95Ms: null });
  assert.equal(distribution(Array.from({ length: 20 }, (_, i) => 20 - i)).p95Ms, 19);
});

test('series compares verified batches and does not export device, variable, workspace or attempt details', async t => {
  const files = async values => Promise.all(values.map(async elapsed =>
    (await createFixture(t, false, { elapsed, passed: true, steps: true })).input));
  const input = await files([902, 780, 764]);
  const baseline = await files([1030, 995, 1000]);
  const summary = await analyzeSeries({ input, baseline, expected: 3 });
  assert.deepEqual(summary.comparison, { samePositions: true, reasons: [], deltaMs: -220, deltaPercent: -22 });
  assert.equal(summary.current.rounds[0].tailMs, 282);
  assert.equal(summary.current.flows.length, 3);
  assert.equal(summary.current.transport.rpcOk, null);
  assert.equal(summary.current.rounds[1].transport.retryTaps, null);
  assert.match(markdown(summary), /仅统计有记录的设备/);
  assert.equal(summary.current.flows[0].timings.count, 3);
  assert.match(markdown(summary), /减少 0.220 秒/);
  assert.doesNotMatch(JSON.stringify(summary), /private|APP_PIN|example-only|work|[0-9a-f]{32}|agent\/runs/);
  const root = await directory(t);
  const copy = path.join(root, 'copied');
  await fs.cp(path.dirname(input[0]), copy, { recursive: true });
  await assert.rejects(analyzeSeries({ input, baseline: [path.join(copy, 'summary.json')] }), /repeated/);
  await assert.rejects(analyzeSeries({ input, expected: 20 }), /expected number/);
  for (const changed of [{ setting: 'different' }, { device: 'changed' }, { dynamic: true }]) {
    const { input: other } = await createFixture(t, false, { ...changed, passed: true, steps: true });
    await assert.rejects(analyzeSeries({ input: [...input, other] }), /inputs, execution/);
  }
  const retry = (await createFixture(t, false, { passed: true, steps: true, retry: true })).input;
  const skipped = await analyzeSeries({ input: [retry, ...input.slice(1)], baseline });
  assert.equal(skipped.comparison.deltaPercent, null);
  assert.deepEqual(skipped.comparison.reasons, ['RETRY_OBSERVED']);
  const result = await analyzeSeries({ input: input.slice(0, 1), baseline });
  assert.equal(result.comparison.deltaMs, null);
  assert.ok(result.comparison.reasons.includes('SAMPLE_COUNT'));
});

test('focus diagnostics distinguish a slow observation from a repeated Flow and missing data', async t => {
  const old = { commandMs: 2800, visibleMs: 3300, focus: null };
  const event = { ...old, focus: { dispatchMs: 770, waitMs: 2010, firstFocusMs: 1600,
    stable: true, samples: 3, timeouts: 1, readErrors: 0, reactivated: false } };
  assert.equal(launchStats([old]).focusChecks, null);
  const data = launchStats([old, event, { ...event, focus: { ...event.focus, reactivated: true, readErrors: 2 } }]);
  assert.deepEqual(data.focusChecks, { recorded: 2, stable: 2, observations: 6, timeouts: 2, readErrors: 2, reactivations: 1 });
  assert.equal(data.stableFocus.count, 2);
  assert.equal(data.firstVisible.count, 3);
  const sample = await createFixture(t, false, { passed: true, traced: true });
  const report = await analyzeSeries({ input: [sample.input] });
  report.current.launch = { other: data, afterStop: launchStats([old]) };
  const page = markdown(report);
  assert.match(page, /其他启动共 3 次/);
  assert.match(page, /有焦点记录 2 次.*查询超时 2 次/);
  assert.equal(report.current.retried, 0);
});

test('series locates the side, round and shard with an unconfirmed release without exposing attempt paths', async t => {
  const sample = async () => (await createFixture(t, false, { passed: true })).input;
  const current = await sample(), good = await sample(), broken = await sample();
  const summary = JSON.parse(await fs.readFile(broken, 'utf8'));
  summary.status = 'incomplete';
  Object.assign(summary.shards[0], { status: 'incomplete', reason: 'RELEASE_UNCONFIRMED', released: false });
  await fs.writeFile(broken, JSON.stringify(summary));
  await assert.rejects(analyzeSeries({ input: [current], baseline: [good, broken] }), error => {
    assert.match(error.message, /Baseline batch 2: Unconfirmed attempt on shard 1 \(RELEASE_UNCONFIRMED\)/);
    assert.doesNotMatch(error.message, /agent[/\\]runs/);
    return true;
  });
});

test('replay groups require complete numbered batches and verify the original receipts', async t => {
  const root = await directory(t), base = await directory(t);
  for (const folder of [root, base]) {
    for (const n of [2, 1]) {
      const fixture = await createFixture(t, false, { passed: true, elapsed: 700 + n });
      await fs.cp(fixture.root, path.join(folder, 'batch-' + n), { recursive: true });
    }
  }
  const out = path.join(root, 'out.json');
  const args = ['--replay', root, '--baseline-replay', base, '--output', out];
  await assert.rejects(runSeries(args), /expected-rounds/);
  await assert.rejects(runSeries([...args, '--expected-rounds', '3']), /missing/);
  await assert.rejects(runSeries([...args, '--expected-rounds', '1']), /Unexpected/);
  args.push('--expected-rounds', '2');
  await assert.rejects(runSeries([...args, '--input', 'any']), /one source/);
  assert.equal(await runSeries(args), 0);
  const result = JSON.parse(await fs.readFile(out, 'utf8'));
  assert.deepEqual(result.current.rounds.map(r => r.elapsedMs), [701, 702]);
  assert.equal(result.baseline.passed, 2);
  await fs.appendFile(path.join(base, 'batch-2', 'junit.xml'), ' ');
  await assert.rejects(runSeries([...args.slice(0, 4), '--output', out + '.json', '--expected-rounds', '2']), /JUnit/);
  await fs.mkdir(path.join(root, 'batch-03'));
  await assert.rejects(runSeries(args), /Unexpected/);
});

test('series keeps failures in the denominator, writes a red CI summary, and rejects an incomplete archive', async t => {
  const { root, input } = await createFixture(t);
  const good = await createFixture(t, false, { passed: true });
  const output = path.join(root, 'report.md');
  const args = ['--input', input, '--input', good.input, '--output', output, '--expected-rounds', '2', '--require-success'];
  assert.equal(await runSeries(args), 1);
  const text = await fs.readFile(output, 'utf8');
  assert.match(text, /通过 1 \/ 2 轮/);
  assert.match(text, /步骤记录不全/);
  await assert.rejects(runSeries(args), /exist/i);
  const current = (await analyzeSeries({ input: [input, good.input] })).current;
  assert.equal(current.timings.count, 1);
  assert.deepEqual(current.flows[0].failures, [1]);
  assert.equal(current.flows[0].mixedOutcomes, true);
  assert.equal(current.flows[1].mixedOutcomes, false);
  assert.deepEqual(current.firstPass, { passed: 0, unknown: 1, passedWithRetry: 0 });
  await fs.appendFile(path.join(root, 'junit.xml'), ' ');
  await assert.rejects(analyzeSeries({ input: [input] }), /combined JUnit/);
  await assert.rejects(runSeries(['--input', input, '--output', output, '--expected-rounds', '2.0']), /shard-series/);
});

test('series binds retries to the entry trace, never to every Flow sharing a shard', async t => {
  const run = async options => (await createFixture(t, false, { passed: true, traced: true, ...options })).input;
  const input = [await run({ retried: 'flow/app.yaml' }), await run({}), await run({ incomplete: true })];
  const report = await analyzeSeries({ input });
  const { flows, firstPass } = report.current;
  assert.deepEqual(firstPass, { passed: 1, unknown: 1, passedWithRetry: 1 });
  assert.deepEqual(flows.map(f => f.retryPassed), [[], [1], []]);
  assert.deepEqual(flows.map(f => f.retryUnknown), [[3], [3], [3]]);
  const conflict = await analyzeSeries({ input: [await run({ conflictingRetry: true })] });
  assert.deepEqual(conflict.current.firstPass, { passed: 0, unknown: 1, passedWithRetry: 0 });
  assert.match(markdown(report), /重试后通过轮次/);
  assert.doesNotMatch(markdown(report), /app\.yaml/);
  await assert.rejects(analyzeSeries({ input: [await run({ badBinding: true })] }), /trace binding/);
});

function exampleEnvironment(build) {
  const device = { kind: 'emulator', system: 'HarmonyOS', version: '6.0.2', api: 22, backend: 'rpc',
    widthPx: 1256, heightPx: 2760, densityDpi: 560, locale: 'zh-CN', theme: 'light' };
  return { runnerSha256: hash(build), hapSha256: hash('hap'), dataVersion: 'private-data-v1',
    devices: [{ ...device }, { ...device }] };
}

test('environment declarations are bound to the summary bytes and limit the comparison to one variable', async t => {
  const root = await directory(t), context = path.join(root, 'context.json');
  async function cohort(name, elapsed) {
    const inputs = [], group = { environment: exampleEnvironment(name), summaries: [] };
    for (let i = 0; i < 3; i++) {
      const { input } = await createFixture(t, false, { passed: true, elapsed, traced: true });
      inputs.push(input);
      group.summaries.push(hash(await fs.readFile(input)));
    }
    return { inputs, group };
  }
  const a = await cohort('current', 800), b = await cohort('previous', 1000);
  const record = { schemaVersion: 1, groups: [b.group, a.group] };
  const save = () => fs.writeFile(context, JSON.stringify(record));
  const profile = path.join(root, 'current.json');
  const bound = path.join(root, 'manifest.json');
  await fs.writeFile(profile, JSON.stringify(a.group.environment));
  const args = ['--profile', profile, ...a.inputs.flatMap(file => ['--input', file]), '--output', bound];
  await assert.rejects(bind(['--input', a.inputs[0], ...args]), /preceding/);
  await assert.rejects(bind([...args, '--input', a.inputs[0]]), /Duplicate/);
  await bind(args);
  assert.deepEqual(JSON.parse(await fs.readFile(bound, 'utf8')).groups, [a.group]);
  await assert.rejects(bind(args), /exist/i);
  const data = { input: a.inputs, baseline: b.inputs, context, vary: 'runnerSha256' };
  await save();
  const report = await analyzeSeries(data);
  assert.equal(report.comparison.deltaPercent, -20);
  assert.equal(report.context.source, 'declared');
  assert.deepEqual(report.context.differences, ['runnerSha256']);
  assert.doesNotMatch(JSON.stringify(report), /private-data|APP_PIN|D:\\/);
  assert.equal(report.current.environments.length, 1);
  assert.deepEqual(report.current.environments[0].devices, exampleEnvironment('current').devices);
  assert.ok(markdown(report).includes('1256 × 2760'));
  assert.doesNotMatch(markdown(report), /private-data/);
  const output = path.join(root, 'context.md');
  assert.deepEqual(report.current.rounds.map(r => r.summarySha256), a.group.summaries);
  const groupOptions = [...a.inputs.flatMap(i => ['--input', i]), ...b.inputs.flatMap(i => ['--baseline', i]),
    '--require-comparable'];
  await assert.rejects(runSeries([...groupOptions, '--output', output]), /needs --baseline and --context/);
  const measure = file => runSeries([...groupOptions, '--context', context, '--vary', 'runnerSha256', '--output', file]);
  assert.equal(await measure(output), 0);
  assert.match(await fs.readFile(output, 'utf8'), /减少 0.200 秒/);
  assert.deepEqual((await analyzeSeries({ ...data, vary: undefined })).comparison.reasons, ['UNDECLARED_CHANGE']);
  await assert.rejects(analyzeSeries({ ...data, vary: 'anything' }), /--vary/);
  await assert.rejects(analyzeSeries({ ...data, context: undefined }), /--vary/);
  a.group.environment.devices[0].api = 26;
  a.group.environment.hapSha256 = hash('new hap');
  await save();
  const mixed = await analyzeSeries(data);
  const refused = path.join(root, 'not-comparable.json');
  assert.equal(await measure(refused), 1);
  assert.deepEqual(JSON.parse(await fs.readFile(refused, 'utf8')).comparison.reasons, ['UNDECLARED_CHANGE']);
  assert.deepEqual(mixed.context.differences, ['runnerSha256', 'hapSha256', 'api']);
  assert.equal(mixed.comparison.deltaMs, null);
  assert.deepEqual(mixed.comparison.reasons, ['UNDECLARED_CHANGE']);
  const id = a.group.summaries.pop();
  record.groups.push({ environment: exampleEnvironment('current'), summaries: [id] });
  await save();
  const split = await analyzeSeries(data);
  assert.equal(split.comparison.deltaMs, null);
  assert.deepEqual(split.current.environments.map(g => g.rounds), [[1, 2], [3]]);
  assert.match(markdown(split), /以下环境分开统计/);
  record.groups[2].environment.devices[0].backend = 'hdc';
  await save();
  assert.ok((await analyzeSeries(data)).comparison.reasons.includes('BACKEND_MISMATCH'));
  record.groups[2].summaries[0] = a.group.summaries[0];
  await save();
  await assert.rejects(analyzeSeries(data), /duplicate summary/);
  record.groups[2].summaries[0] = hash('not supplied');
  await save();
  await assert.rejects(analyzeSeries(data), /exact batch/);
  record.groups[2].environment.devices[0].serial = 'do-not-log';
  await save();
  await assert.rejects(analyzeSeries(data), /Unexpected fields/);
});
