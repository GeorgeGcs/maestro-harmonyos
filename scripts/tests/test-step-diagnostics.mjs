import assert from 'node:assert/strict';
import test from 'node:test';
import { stepDurationMs, summarizeTransport, transportLimit, transportNotes } from '../step-diagnostics.mjs';

const log = (...events) => events.map(line => `step=4 ${line}`).join('\r\n') + '\r\n';
const request = 'input=1 kind=INPUT_TAP hdc=requested';
const launch = 'kind=INPUT_TAP hdc=process_started callId=d3cfa0c9-8f29-4334-85c4-b90038755e97';
const ack = 'input=1 kind=INPUT_TAP receipt=confirmed';
const fallback = 'layout=1 rpc=failed reason=rpc_read_failed_HdcException policy=fallback';

test('only verified pixel ranges and region digests are reflected in the notes', () => {
  const profile = 'd'.repeat(64);
  const stats = n => summarizeTransport(log('visual=regions pixels=' + n + ' total=30 profile=' + profile), 4);
  assert.deepEqual(stats(10).area, { pixels: 10, total: 30, profile });
  assert.match(transportNotes(stats(10)).join(' '), /10 \/ 30/);
  assert.equal(stats(0).available, false);
  assert.equal(stats(31).available, false);
});

test('a focused lookup is neither a full layout nor proof of an input', () => {
  const hit = summarizeTransport(log('idQuery=hit elapsedMs=78', 'metrics lookupUs=78347'), 4);
  assert.deepEqual(hit.idQuery, { outcome: 'hit', elapsedMs: 78 });
  assert.equal(hit.incomplete, false);
  assert.equal(hit.rpcOk + hit.hdcOk + hit.confirmed, 0);
  assert.match(transportNotes(hit).join(' '), /唯一匹配/);
  for (const reason of ['miss', 'mismatch', 'ambiguous', 'outside', 'unavailable']) {
    const row = summarizeTransport(log('idQuery=' + reason + ' elapsedMs=0', 'layout=1 rpc=ok'), 4);
    assert.equal(row.incomplete, false);
    assert.equal(row.rpcOk, 1);
    assert.match(transportNotes(row).join(' '), /按原选择器/);
  }
  const saved = summarizeTransport(log('idQuery=skipped reason=full_layout_cheaper', 'layout=1 rpc=ok'), 4);
  assert.deepEqual(saved.idQuery, { outcome: 'skipped' });
  assert.match(transportNotes(saved).join(' '), /优先查询完整控件树/);
  assert.equal(summarizeTransport(log('idQuery=hit elapsedMs=1', 'idQuery=miss elapsedMs=1'), 4).available, false);
});

test('adaptive pauses are displayed without adding them to the phase timers', () => {
  const row = summarizeTransport(log('adaptive=confirm delayMs=45', request, ack,
    'adaptive=settle delayMs=40', 'metrics confirmUs=130000 settleUs=200000'), 4);
  assert.deepEqual(row.adaptiveWaitMs, { confirm: 45, settle: 40 });
  assert.equal(row.incomplete, false);
  assert.equal(row.confirmed, 1);
  assert.match(transportNotes(row).join(' '), /45 ms.*40 ms.*130 ms.*200 ms/);
  assert.equal(summarizeTransport(log('adaptive=settle delayMs=0', request), 4).incomplete, true);
  assert.equal(summarizeTransport(log('adaptive=settle delayMs=40', 'adaptive=settle delayMs=40', ack), 4).available, false);
});

test('step phase totals are optional and cannot confirm an input or replace a real assertion', () => {
  const events = summarizeTransport(log(request, 'metrics lookupUs=23 inputUs=456123 confirmUs=3900 settleUs=700400 fallbackUs=300010'), 4);
  assert.deepEqual(events.phasesUs, { lookup: 23, input: 456123, confirm: 3900, settle: 700400, fallback: 300010 });
  assert.equal(events.missing, 1);
  assert.equal(events.confirmed, 0);
  assert.match(transportNotes(events).join(' '), /回执未确认.*456 ms.*700 ms.*重复相加/);
  assert.equal(summarizeTransport(log(launch, request, ack)).phasesUs, undefined);
  const observation = summarizeTransport(log('metrics lookupUs=0 firstTarget=FINAL_AMBIGUOUS'));
  assert.match(transportNotes(observation).join(' '), /稳定后有多个匹配项.*完整断言/);
  assert.equal(summarizeTransport(log('metrics screenshotUs=1000000')).phasesUs.screenshot, 1000000);
  for (const bad of ['lookupUs=-1', 'constructorUs=0', 'inputUs=2 inputUs=3', 'firstTarget=constructor',
    'firstTarget=__proto__', 'firstTarget=CHANGED firstTarget=SAME', 'inputUs=0 receipt=confirmed']) {
    assert.equal(summarizeTransport(log('metrics ' + bad)).available, false);
  }
  assert.equal(summarizeTransport(log('metrics lookupUs=1', 'metrics lookupUs=2')).available, false);
});

test('layout fallback confirms a read but never increments the tap counter', () => {
  const counts = summarizeTransport(log(request, launch, ack, fallback,
    'layout=1 hdc=ok route=fallback', 'layout=2 hdc=ok route=direct'), 4);
  assert.deepEqual(counts, {
    available: true, rpcOk: 0, rpcFailed: 1, hdcOk: 2, hdcFailed: 0, fallbackOk: 1, fallbackFailed: 0,
    requested: 1, confirmed: 1, rejected: 0, unknown: 0, missing: 0, retryTaps: 0, omitted: 0, incomplete: false,
  });
  const notes = transportNotes(counts).join(' ');
  assert.match(notes, /不会重发点击/);
  assert.doesNotMatch(notes, /触发点击重试|效果成功/);
});

test('accessibility fallback and timeout have distinct explanations without echoing the device response', () => {
  const counts = summarizeTransport(log('layout=1 rpc=missing_accessibility', 'layout=1 hdc=ok route=rpc_missing_accessibility',
    'layout=2 hdc=ok route=rpc_missing_accessibility'), 4);
  assert.equal(counts.incomplete, false);
  assert.equal(counts.rpcFailed, 1);
  assert.equal(counts.fallbackOk, 2);
  assert.match(transportNotes(counts).join(' '), /无障碍/);
  assert.equal(summarizeTransport(log(fallback, 'layout=1 hdc=ok route=rpc_missing_accessibility'), 4).available, false);
  const timeout = summarizeTransport(log('layout=1 rpc=failed reason=rpc_read_failed_HdcTimeoutException policy=required'), 4);
  assert.match(transportNotes(timeout).join(' '), /RPC 取树超时/);
  assert.equal(timeout.fallbackOk, 0);
});

test('an unanswered command stays unconfirmed despite a successful layout or a process id', () => {
  for (const event of ['layout=1 rpc=ok', 'layout=1 hdc=ok route=rpc_budget_too_small']) {
    const counts = summarizeTransport(log(request, launch, event), 4);
    assert.equal(counts.missing, 1);
    assert.equal(counts.confirmed, 0);
    assert.match(transportNotes(counts)[0], /重跑前请先核对/);
  }
});

test('separates a remote failure from an unknown receipt and an explicit retry', () => {
  const counts = summarizeTransport(log(request, 'input=1 kind=INPUT_TAP receipt=rejected', 'tap=retry reason=no_change',
    'input=2 kind=INPUT_TAP hdc=requested', 'input=2 kind=INPUT_TAP receipt=unknown'));
  assert.equal(counts.requested, 2);
  assert.equal(counts.rejected, 1);
  assert.equal(counts.missing, 0);
  assert.equal(counts.unknown, 1);
  assert.equal(counts.retryTaps, 1);
  assert.match(transportNotes(counts).join(' '), /命令返回失败.*触发点击重试/);
});

test('truncated or unmatched records never promote a fallback or conceal unknowns', () => {
  const cut = summarizeTransport(log('omitted=19', 'layout=1 hdc=ok route=fallback', 'input=1 kind=INPUT_TAP receipt=unknown'));
  assert.equal(cut.incomplete, true);
  assert.equal(cut.omitted, 19);
  assert.equal(cut.unknown, 1);
  assert.equal(cut.fallbackOk, 0);
  assert.match(transportNotes(cut).join(' '), /省略了 19 条/);
  const missing = summarizeTransport(log(fallback, 'layout=2 hdc=ok route=direct'));
  assert.equal(missing.incomplete, true);
  assert.equal(missing.fallbackOk, 0);
  assert.equal(summarizeTransport(log(fallback, 'layout=1 hdc=failed route=fallback')).fallbackFailed, 1);
  assert.equal(summarizeTransport(log(fallback.replace('policy=fallback', 'policy=required'))).incomplete, false);
});

test('foreign, duplicated or malformed evidence cannot be rendered as a confirmed command', () => {
  for (const value of [log(request, ack).replace('step=4', 'step=6'), log(request, request),
    log(request, ack, ack), log(request, ack.replace('_TAP', '_SWIPE')), log('layout=1 rpc=ok', 'layout=1 hdc=ok route=fallback'),
    log('bogus receipt=confirmed'), log(request, ack).repeat(25), ' '.repeat(transportLimit + 1)]) {
    const counts = summarizeTransport(value, 4);
    assert.equal(counts.available, false);
    assert.match(transportNotes(counts)[0], /无法确认/);
  }
  assert.equal(summarizeTransport(log(request, ack), 7).available, false);
  assert.deepEqual(transportNotes(null), []);
});

test('focus timing stays separate from input receipts and rejects inconsistent samples', () => {
  const line = 'launch=focus dispatchMs=400 firstFocusMs=300 waitMs=780 samples=2 timeouts=0 readErrors=0 reactivated=false stable=true';
  const t = summarizeTransport(log('focus=separate_queries', line), 4);
  assert.equal(t.available, true);
  assert.equal(t.launch.firstFocusMs, 300);
  assert.equal(t.launch.waitMs, 780);
  assert.equal(t.confirmed, 0);
  assert.match(transportNotes(t)[0], /780 ms/);
  for (const bad of [line.replace('samples=2', 'samples=1'), line.replace('300', 'missing'), line.replace('300', '800')]) {
    assert.equal(summarizeTransport(log(bad), 4).available, false);
  }
  assert.equal(summarizeTransport(log(line, line), 4).available, false);
});

test('timing requires a matching monotonic event pair, and distinguishes zero from missing data', () => {
  const start = { event: 'stepStarted', stepId: 'id', flowExecutionId: 'flow', executionSequence: 0, elapsedNanos: 8 };
  const end = { ...start, event: 'stepInterrupted', elapsedNanos: 123500008 };
  assert.equal(stepDurationMs(start, end), 124);
  assert.equal(stepDurationMs(start, { ...start, event: 'stepFinished' }), 0);
  for (const invalid of [{ stepId: 'other' }, { flowExecutionId: 'other' }, { executionSequence: 2 },
    { elapsedNanos: 1 }, { elapsedNanos: 1e19 }, { event: 'stepStarted' }]) {
    assert.equal(stepDurationMs(start, { ...end, ...invalid }), null);
  }
  assert.equal(stepDurationMs(null, end), null);
});
