import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { digestPattern, hash, readBytes, requireValue, uniqueJson, uuid } from '../validation/io.mjs';
import { buildEvidenceSummary } from '../export-run-evidence.mjs';

const limit = 8 * 1024 * 1024;
const integer = n => Number.isSafeInteger(n) && n >= 0;
const time = n => integer(n) && n <= 31 * 86400000;
const text = (s, pattern) => typeof s === 'string' && pattern.test(s);
const code = s => text(s, /^[A-Z0-9_]{1,80}$/);
const source = s => typeof s === 'string' && s.length <= 32768 && !/[\\:\x00-\x1f\x7f]/.test(s) &&
  s.split('/').every(part => part && part !== '.' && part !== '..');
const check = (ok, what) => requireValue(ok, 'Invalid batch ' + what + '.');
const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const keyOf = (mode, index, file) => JSON.stringify([mode === 'all' ? index : 0, file]);

function parseSlot(plan, run, index, elapsedMs, attempts) {
  check(plan?.index === index && run?.index === index && Array.isArray(plan.entries) && plan.entries.length &&
    Array.isArray(run.flows) && run.flows.length === plan.entries.length, 'shard assignment');
  const { readyMs, startMs, runMs, finishedMs, released, reason, attempt, status } = run;
  const complete = status === 'passed' || status === 'failed';
  check(typeof released === 'boolean' && (complete || status === 'incomplete') && (!complete || released) &&
    (status === 'passed' ? reason === null : code(reason) || (status === 'failed' && reason === null)), 'shard outcome');
  check(time(finishedMs) && finishedMs <= elapsedMs && (readyMs === null || (time(readyMs) && readyMs <= finishedMs)) &&
    (startMs === null ? runMs === null && !complete : time(startMs) && readyMs !== null && readyMs <= startMs &&
      time(runMs) && startMs + runMs <= finishedMs), 'timeline');
  check(!released || readyMs !== null, 'release');
  if (attempt !== null) {
    const keys = typeof attempt === 'string' ? attempt.split('/') : [];
    check(keys.length === 5 && keys[0] === 'shard-' + index && keys[1] === 'agent' && keys[2] === 'runs' &&
      uuid.test(keys[3]) && uuid.test(keys[4]) && !attempts.has(keys[3]) && !attempts.has(keys[4]) && keys[3] !== keys[4],
    'attempt identity');
    attempts.add(keys[3]); attempts.add(keys[4]);
  } else check(!complete && !released, 'missing attempt');

  const flows = plan.entries.map((entry, i) => {
    const f = run.flows[i];
    check(source(entry?.file) && f?.file === entry.file && text(entry.sha256, digestPattern) &&
      (entry.dependenciesSha256 === null || text(entry.dependenciesSha256, digestPattern)) &&
      typeof entry.unresolved === 'boolean' && !(entry.unresolved && entry.timed) &&
      typeof entry.timed === 'boolean' && typeof entry.pinned === 'boolean' &&
      (entry.estimatedMs === null ? !entry.timed : time(entry.estimatedMs)), 'Flow identity or estimate');
    const observed = f.status === 'passed' || f.status === 'failed';
    check(observed ? startMs !== null && time(f.elapsedMs) :
      !complete && (f.status === 'not-run' || f.status === 'unknown') && f.elapsedMs === null, 'Flow status or time');
    return { file: f.file, sha256: entry.sha256, estimatedMs: entry.estimatedMs, timed: entry.timed,
      dependenciesSha256: entry.dependenciesSha256 ?? null, unresolved: !!entry.unresolved,
      pinned: !!entry.pinned, status: f.status, elapsedMs: f.elapsedMs, index };
  });
  check(!complete || (status === 'failed') === flows.some(f => f.status === 'failed'), 'status versus Flows');
  const estimatedMs = flows.some(f => f.estimatedMs === null) ? null : flows.reduce((n, f) => n + f.estimatedMs, 0);
  check(estimatedMs === plan.estimatedMs && new Set(flows.map(f => f.file)).size === flows.length, 'repeated path or estimate');
  return { index, status, reason, released, readyMs, startMs, runMs, finishedMs, estimatedMs, flows, attempt,
    waitMs: startMs === null ? null : startMs - readyMs,
    closeMs: startMs === null ? null : finishedMs - startMs - runMs };
}

// Never take a file to open or an executable argument from a Flow name, prior report or Git ref.
export function validateBatch(value) {
  check(value?.protocol === 'maestro.harmonyos.shard-result' && value.schemaVersion === 1 && time(value.elapsedMs), 'header');
  const { plan, status, elapsedMs } = value;
  check(plan?.protocol === 'maestro.harmonyos.shard-plan' && plan.schemaVersion === 1 && ['split', 'all'].includes(plan.mode) &&
    integer(plan.total) && plan.total <= 4096 && integer(plan.selected) && plan.selected > 0 && plan.selected <= plan.total &&
    ['all', 'full', 'exact'].includes(plan.selection) && (plan.selection === 'exact' || plan.selected === plan.total) &&
    Array.isArray(plan.reasons) && plan.reasons.every(code) &&
    (plan.selection === 'all' ? plan.git === null : text(plan.git?.base, oid) && text(plan.git?.head, oid)), 'plan');
  check(Array.isArray(value.shards) && Array.isArray(plan.shards) && value.shards.length > 0 && value.shards.length <= 16 &&
    plan.shards.length === value.shards.length, 'shard count');
  const slots = new Set();
  const shards = value.shards.map((s, i) => parseSlot(plan.shards[i], s, i + 1, elapsedMs, slots));
  const flows = shards.flatMap(s => s.flows);
  check(flows.length <= 4096 && flows.length === plan.selected * (plan.mode === 'all' ? shards.length : 1), 'execution count');
  if (plan.mode === 'all') {
    check(shards.every(s => s.flows.length === plan.selected && s.flows.every((f, i) =>
      !f.pinned && f.file === shards[0].flows[i].file && f.sha256 === shards[0].flows[i].sha256 &&
      f.dependenciesSha256 === shards[0].flows[i].dependenciesSha256 && f.unresolved === shards[0].flows[i].unresolved)), 'replicas');
  } else check(new Set(flows.map(f => f.file)).size === plan.selected, 'duplicate split');
  const expected = shards.some(s => !s.released || s.status === 'incomplete') ? 'incomplete' :
    shards.some(s => s.status === 'failed') ? 'failed' : 'passed';
  check(status === expected, 'final status');
  const totals = { passed: 0, failed: 0, 'not-run': 0, unknown: 0 };
  for (const f of flows) totals[f.status]++;
  return { status, mode: plan.mode, selection: plan.selection, selected: plan.selected, total: plan.total,
    reasons: plan.reasons, elapsedMs, executions: flows.length, totals, shards };
}

// Source snapshots on disk are named by hash. Do not guess the path if two files had identical content.
function deviceDetails(summary, index, sources, root) {
  const names = new Map();
  for (const item of sources) {
    const file = item.files.find(f => f.path === item.path);
    for (const ref of [file, ...(file.dependencies ?? [])]) {
      const local = typeof ref?.path === 'string' ? ref.path.replaceAll('\\', '/') : '';
      if (!text(ref?.sha256, digestPattern) || typeof ref.content !== 'string' || hash(ref.content) !== ref.sha256) continue;
      const name = local.startsWith(root) ? local.slice(root.length) : '';
      const key = 'sources/' + ref.sha256 + '.yaml';
      names.set(key, source(name) && (!names.has(key) || names.get(key) === name) ? name : null);
    }
  }
  const paths = new Map(index.entries.map(entry => [entry.stepId, names.get(entry.source?.flow) ?? null]));
  const highlight = step => {
    if (!step) return null;
    const t = step.transport;
    return { sequence: step.sequence, line: step.line, command: step.command, elapsedMs: step.elapsedMs,
      file: paths.get(step.stepId) ?? null, status: step.status, retry: step.retry, waitUnsatisfied: step.waitUnsatisfied,
      rpc: t?.available ? t.rpcOk : null, hdc: t?.available ? t.hdcOk : null,
      fallback: t?.available ? t.fallbackOk + t.fallbackFailed : null };
  };
  const failed = summary.steps.find(s => s.stepId && s.stepId === summary.failedStepId);
  const slowest = summary.steps.find(s => s.stepId && s.stepId === summary.slowestStepId);
  const leaves = summary.steps.filter(step => step.command && step.elapsedMs !== null &&
    !['runFlow', 'repeat', 'retry'].includes(step.command)).sort((a, b) => b.elapsedMs - a.elapsedMs).slice(0, 5);
  const problems = summary.steps.filter(step => step.status === 'failed' || step.waitUnsatisfied).slice(0, 5);
  return { totals: summary.totals, failed: highlight(failed), slowest: highlight(slowest),
    retryObserved: summary.steps.some(step => step.retry.some(number => number > 1)),
    details: Array.from(new Set([failed, ...problems, ...leaves].filter(Boolean)), highlight) };
}

// Bind every nested event to the *entry* Flow using the trace header, not
// the location of a shared subflow. Older traces may not have that header.
function flowObservations(shard, traces, summary, root) {
  const byStep = new Map(summary.steps.map(s => [s.stepId, s]));
  const byFile = new Map(shard.flows.map(f => [root + f.file, f]));
  const records = new Map();
  for (const trace of traces) {
    if (typeof trace.file !== 'string' || typeof trace.sha256 !== 'string') continue;
    const flow = byFile.get(trace.file.replaceAll('\\', '/'));
    check(flow && flow.sha256 === trace.sha256 && !records.has(flow.file), 'Flow trace binding');
    const steps = trace.steps.map(time => ({ ...time, step: byStep.get(time.id) }))
      .sort((a, b) => a.step.sequence - b.step.sequence);
    const repeated = steps.some(({ step }) => step.retry.some(n => n > 1));
    const record = { retried: repeated || (trace.complete ? false : null), launches: [] };
    records.set(flow.file, record);
    if (!trace.complete) continue;
    for (let i = 0; i < steps.length; i++) {
      const { step, start, end } = steps[i];
      if (step.command !== 'launchApp' || step.status !== 'passed') continue;
      const previous = steps[i - 1]?.step, next = steps[i + 1];
      // A successful, adjacent assertVisible is an observable milestone.
      // It says nothing about unobserved UI readiness or first frame time.
      const ready = next?.step.command === 'assertVisible' && next.step.status === 'passed' &&
        next.step.sequence === step.sequence + 1 && next.start >= end && !next.step.waitUnsatisfied;
      record.launches.push({
        afterStop: previous?.command === 'stopApp' && previous.status === 'passed' && previous.sequence + 1 === step.sequence,
        commandMs: step.elapsedMs, visibleMs: ready ? Math.round((next.end - start) / 1e6) : null,
        focus: step.transport?.launch ?? null,
      });
    }
  }
  return records;
}

async function verifyAttempt(base, shard, mode, devices, assignment, observe) {
  requireValue(shard.attempt && shard.released && shard.status !== 'incomplete',
    'Unconfirmed attempt on shard ' + shard.index + ' (' + (shard.reason ?? 'INCOMPLETE') +
    '). Inspect the original session and release receipt. A later recovery does not change the batch outcome.');
  const dir = path.join(base, ...shard.attempt.split('/'));
  // Reuse the evidence exporter's manifest, file confinement, SHA-256 and step validation.
  const traces = [];
  const summary = await buildEvidenceSummary(dir, { onTrace: trace => traces.push(trace) });
  const meta = uniqueJson(await readBytes(path.join(dir, 'agent-manifest.json'), limit));
  const refs = new Map(meta.files.map(row => [row.path, row.sha256]));
  const checked = async (name, max = limit) => {
    const bytes = await readBytes(path.join(dir, name), max);
    check(hash(bytes) === refs.get(name), 'attachment digest');
    return bytes;
  };
  const result = uniqueJson(await checked('result.json')).data;
  const input = uniqueJson(await checked('input.json', 32 * 1024 * 1024));
  const junit = await checked('junit.xml');
  const details = uniqueJson(await checked('shard-manifest.json'));
  check(result.artifacts?.junitPath === 'junit.xml' && result.artifacts.manifestPaths?.includes('shard-manifest.json') &&
    details.schemaVersion === 1 && details.shard === shard.index &&
    isDeepStrictEqual(details.entries, [{ relativePath: 'junit.xml', sha256: hash(junit), sizeBytes: junit.length }]) &&
    Array.isArray(details.tests) && details.tests.length === shard.flows.length, 'test manifest');
  const tests = new Map(details.tests.map(test => [test.file, test]));
  for (const f of shard.flows) {
    const test = tests.get(f.file);
    check(test && test.elapsedMs === f.elapsedMs && test.status === (f.status === 'passed' ? 'SUCCESS' : 'ERROR'), 'observed outcome or duration');
  }
  check(result?.input?.sha256 === refs.get('input.json') && result.input.path === 'input.json' &&
    result.runId === summary.runId && result.attemptId === summary.attemptId &&
    result.status === shard.status && summary.status === shard.status &&
    summary.cleanup.state === 'complete' && summary.cleanup.errorCount === 0 &&
    typeof result.deviceId === 'string' && result.deviceId.length > 0 && !devices.has(result.deviceId) &&
    input.deviceId === result.deviceId && input.request?.configuration?.shard === shard.index &&
    input.request.configuration.mode === mode, 'session binding');
  devices.add(result.deviceId);
  const sources = input.request.sources;
  check(Array.isArray(sources) && sources.length === shard.flows.length, 'source count');
  const workspace = input.request.configuration.workspace;
  check(isDeepStrictEqual(input.request.configuration.assignment, assignment), 'input assignment');
  check(typeof workspace === 'string' && workspace.length > 0, 'workspace');
  const root = workspace.replaceAll('\\', '/').replace(/\/$/, '') + '/';
  const paths = new Set();
  for (const item of sources) {
    const file = item?.files?.find(f => f.path === item.path);
    const local = typeof item?.path === 'string' ? item.path.replaceAll('\\', '/') : '';
    const found = shard.flows.filter(f => local === root + f.file && file?.sha256 === f.sha256);
    check(found.length === 1 && !paths.has(found[0].file) && typeof file.content === 'string' &&
      hash(file.content) === file.sha256, 'source path or digest');
    paths.add(found[0].file);
  }
  const index = uniqueJson(await checked('evidence-index.json', 32 * 1024 * 1024)).data;
  const observations = flowObservations(shard, traces, summary, root);
  if (observe) {
    // Session identity and environment values are private. Only compare keys in memory, never export them.
    const environment = input.request.configuration.environment;
    check(environment && typeof environment === 'object' && !Array.isArray(environment) &&
      Object.values(environment).every(v => typeof v === 'string'), 'environment');
    // Layout mode can differ between two cohorts, but not within one. Never drop user-defined Flow variables.
    const switches = new Set(['MAESTRO_HARMONYOS_LAYOUT_RPC_REQUIRED', 'MAESTRO_HARMONYOS_LAYOUT_RPC_AUTO']);
    const keys = Object.keys(environment).sort();
    const fingerprint = names => hash(JSON.stringify(names.map(name => [name, environment[name]])));
    observe({ run: result.runId, attempt: result.attemptId, target: hash(result.deviceId), observations,
      full: fingerprint(keys), inputs: fingerprint(keys.filter(name => !switches.has(name))) });
  }
  return deviceDetails(summary, index, sources, root);
}

export async function loadBatch(file, verify = false, observe) {
  const bytes = await readBytes(file, limit);
  const raw = uniqueJson(bytes);
  const report = validateBatch(raw);
  if (verify) {
    const base = path.dirname(path.resolve(file)), devices = new Set();
    check(isDeepStrictEqual(raw.plan, uniqueJson(await readBytes(path.join(base, 'plan.json'), limit / 2))), 'plan copy');
    check(hash(await readBytes(path.join(base, 'junit.xml'), limit * 4)) === raw.junitSha256, 'combined JUnit');
    const summarySha256 = hash(bytes);
    const receipt = observe && (item => observe({ ...item, summarySha256 }));
    for (const shard of report.shards) {
      shard.evidence = await verifyAttempt(base, shard, report.mode, devices, raw.plan.shards[shard.index - 1], receipt);
    }
  }
  // Attempts are private host-side locators. The shareable result contains only shard numbers and relative Flow names.
  for (const shard of report.shards) delete shard.attempt;
  return { ...report, verified: verify };
}

// Split runs compare by path even if work moved. All-device runs compare within the same position only.
function comparisonScope(mode, current, baseline) {
  if (!current.length || !baseline.length) return null;
  const seen = new Set();
  for (const row of [...current, ...baseline]) {
    if (seen.has(row.run) || seen.has(row.attempt)) return 'REPEATED_RECEIPT';
    seen.add(row.run);
    seen.add(row.attempt);
  }
  if (new Set([...current, ...baseline].map(r => r.inputs)).size !== 1) return 'DIFFERENT_VARIABLES';
  if (mode === 'all' && !isDeepStrictEqual(current.map(r => r.target), baseline.map(r => r.target))) {
    return 'DIFFERENT_REPLICAS';
  }
  return null;
}

export function compareBatch(current, baseline, currentReceipts = [], previousReceipts = []) {
  const protocol = 'maestro.harmonyos.shard-review';
  const items = current.shards.flatMap(s => s.flows);
  const old = baseline?.shards.flatMap(s => s.flows) ?? [];
  const comparable = !!baseline && current.mode === baseline.mode &&
    (current.mode === 'split' || current.shards.length === baseline.shards.length);
  const excluded = comparable ? comparisonScope(current.mode, currentReceipts, previousReceipts) : null;
  const prior = new Map(old.map(f => [keyOf(baseline.mode, f.index, f.file), f]));
  const rows = items.map(f => {
    const id = keyOf(current.mode, f.index, f.file);
    const before = comparable ? prior.get(id) : null;
    if (before) prior.delete(id);
    let change;
    if (!baseline) change = 'current';
    else if (!comparable) change = 'different-mode';
    else if (!before) change = 'added';
    else if (f.sha256 !== before.sha256) change = 'edited';
    else if (f.dependenciesSha256 !== before.dependenciesSha256) change = 'dependencies';
    else if (f.unresolved || before.unresolved) change = 'unresolved';
    else if (f.elapsedMs === null || before.elapsedMs === null) change = 'unknown';
    else if (before.status === 'passed' && f.status === 'failed') change = 'regression';
    else if (before.status === 'failed' && f.status === 'passed') change = 'recovered';
    else change = 'same';
    const measured = !excluded && change === 'same' && f.status === 'passed';
    return { ...f, change, previousIndex: before?.index ?? null, previousStatus: before?.status ?? null,
      previousMs: measured ? before.elapsedMs : null, deltaMs: measured ? f.elapsedMs - before.elapsedMs : null };
  });
  const removed = comparable ? [...prior.values()].map(f => ({ file: f.file, index: f.index, previousStatus: f.status })) : [];
  const comparableRun = comparable && !excluded && !removed.length && rows.every(f => f.change === 'same') &&
    current.status === 'passed' && baseline.status === 'passed';
  return { protocol, schemaVersion: 1, current, baseline: baseline ? {
    status: baseline.status, mode: baseline.mode, elapsedMs: baseline.elapsedMs, verified: baseline.verified,
    devices: baseline.shards.length, executed: baseline.executions, comparable, comparableRun, excluded,
    deltaMs: comparableRun ? current.elapsedMs - baseline.elapsedMs : null,
  } : null, rows, removed };
}
