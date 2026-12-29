import { isDeepStrictEqual } from 'node:util';
import { loadBatch } from './results.mjs';
import { requireValue } from '../validation/io.mjs';
import { bindEnvironment, differentFields, readContext } from './context.mjs';

export function distribution(values) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const count = ordered.length;
  const middle = Math.floor(count / 2);
  return { count, minMs: ordered[0], maxMs: ordered.at(-1),
    medianMs: count % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2,
    p95Ms: count < 20 ? null : ordered[Math.ceil(count * .95) - 1] };
}

const counts = ['rpcOk', 'rpcFailed', 'hdcOk', 'hdcFailed', 'fallbackOk', 'fallbackFailed', 'retryTaps'];
// A Flow can run without collecting transport metrics. Do not turn that into a measured zero.
const emptyCounts = () => ({ recordedShards: 0, ...Object.fromEntries(counts.map(key => [key, null])) });
const add = (all, sample) => {
  const recorded = sample.recordedShards ?? Number(sample.transport > 0);
  if (!recorded) return;
  all.recordedShards += recorded;
  for (const key of counts) all[key] = (all[key] ?? 0) + sample[key];
};
const keyOf = (mode, flow) => JSON.stringify([mode === 'all' ? flow.index : 0, flow.file]);

function summarizeFlow(entry) {
  const { file, index, failures, runs } = entry;
  const passed = runs.filter(r => r.status === 'passed');
  return { file, index, failures, timings: distribution(passed.map(r => r.elapsedMs)),
    mixedOutcomes: passed.length > 0 && failures.length > 0,
    retryPassed: passed.filter(r => r.retried).map(r => r.round),
    retryUnknown: runs.filter(r => r.retried === null).map(r => r.round), runs };
}

export function launchStats(events) {
  const observed = events.map(e => e.focus).filter(Boolean);
  const sum = key => observed.reduce((total, value) => total + Number(value[key]), 0);
  const focusChecks = observed.length ? {
    recorded: observed.length, stable: sum('stable'), observations: sum('samples'),
    timeouts: sum('timeouts'), readErrors: sum('readErrors'), reactivations: sum('reactivated'),
  } : null;
  const durations = field => distribution(events.map(field).filter(Number.isSafeInteger));
  return { launches: events.length, focusChecks, command: durations(e => e.commandMs), firstVisible: durations(e => e.visibleMs),
    dispatch: durations(e => e.focus?.dispatchMs), firstFocus: durations(e => e.focus?.firstFocusMs),
    stableFocus: durations(e => e.focus?.stable ? e.focus.waitMs : null) };
}

// Keep at most one full archive in memory. Identity is checked across both sides, even for a renamed copy.
async function cohort(files, seen, label, context) {
  requireValue(files.length > 0 && files.length <= 100, 'Use 1 to 100 batches per group.');
  const rounds = [], entries = new Map(), transport = emptyCounts(), warnings = new Set();
  let first, environment;
  const profiles = new Map(), launches = [];
  for (const [round, file] of files.entries()) {
    const slot = [];
    const fail = hint => { throw new Error(label + ' batch ' + (round + 1) + ': ' + hint); };
    const data = await loadBatch(file, true, receipt => {
      for (const id of [receipt.run, receipt.attempt]) {
        requireValue(!seen.has(id), 'A run or attempt is repeated. Do not count a copied archive twice.');
        seen.add(id);
      }
      slot.push(receipt);
    }).catch(error => fail(error.message));
    if (new Set(slot.map(s => s.full)).size !== 1) fail('different Flow environments across devices.');
    const scope = {
      mode: data.mode, environment: slot[0].full, variables: slot[0].inputs, targets: slot.map(s => s.target),
      shards: data.shards.map(s => s.flows.map(f => [f.file, f.sha256, f.dependenciesSha256, f.unresolved])),
    };
    if (first && !isDeepStrictEqual(scope, first)) {
      fail('inputs, execution order, environment or target positions changed. Use separate groups.');
    }
    first = scope;
    const profile = bindEnvironment(context, slot[0].summarySha256, data.shards, warnings);
    if (profile) {
      environment ??= profile.value;
      if (!profiles.has(profile.key)) profiles.set(profile.key, { rounds: [], value: profile.value });
      profiles.get(profile.key).rounds.push(round + 1);
      if (profiles.size > 1) warnings.add('MIXED_ENVIRONMENTS');
    }
    const metrics = emptyCounts();
    const starts = data.shards.map(s => s.startMs);
    const last = Math.max(...data.shards.map(s => s.startMs + s.runMs));
    let retried = false, retryKnown = true;
    for (const shard of data.shards) {
      add(metrics, shard.evidence.totals);
      if (shard.evidence.retryObserved) retried = true;
      const stats = shard.evidence.totals;
      if (!stats.steps || stats.unconfirmed || stats.timed !== stats.steps || stats.incomplete) warnings.add('PARTIAL_TRACE');
      for (const flow of shard.flows) {
        if (flow.unresolved) warnings.add('DYNAMIC_INPUT');
        const key = keyOf(data.mode, flow);
        if (!entries.has(key)) entries.set(key, { file: flow.file, index: shard.index, runs: [], failures: [] });
        const item = entries.get(key);
        const observation = slot[shard.index - 1].observations.get(flow.file);
        const retry = observation?.retried ?? null;
        if (retry === null) retryKnown = false;
        item.runs.push({ round: round + 1, status: flow.status, elapsedMs: flow.elapsedMs, retried: retry });
        if (flow.status !== 'passed') item.failures.push(round + 1);
        if (observation) launches.push(...observation.launches);
      }
    }
    if (data.status !== 'passed') warnings.add('FAILED_BATCH');
    if (retried || metrics.retryTaps) warnings.add('RETRY_OBSERVED');
    if (metrics.fallbackOk || metrics.fallbackFailed || metrics.hdcFailed || metrics.rpcFailed) warnings.add('TRANSPORT_CHANGE');
    add(transport, metrics);
    rounds.push({ number: round + 1, ...(context ? { summarySha256: slot[0].summarySha256 } : {}),
      status: data.status, elapsedMs: data.elapsedMs,
      executions: data.executions, passed: data.totals.passed, failed: data.totals.failed,
      startMs: Math.min(...starts), startSkewMs: Math.max(...starts) - Math.min(...starts),
      runWindowMs: last - Math.min(...starts), tailMs: data.elapsedMs - last,
      retried, retryKnown, transport: metrics });
  }
  const passed = rounds.filter(r => r.status === 'passed');
  const firstPassUnknown = passed.filter(r => !r.retried && !r.retryKnown).length;
  if (context && firstPassUnknown) warnings.add('RETRY_UNOBSERVED');
  // This signature describes the test inputs, not the partition made by the scheduler.
  const signature = first.mode === 'split' ? first.shards.flat().map(v => JSON.stringify(v)).sort() : first.shards;
  const result = {
    mode: first.mode, devices: first.targets.length, batches: rounds.length, passed: passed.length,
    failed: rounds.length - passed.length, retried: rounds.filter(r => r.retried).length,
    timings: distribution(passed.map(r => r.elapsedMs)), transport, warnings: [...warnings].sort(), rounds,
    firstPass: { passed: passed.filter(r => !r.retried && r.retryKnown).length, unknown: firstPassUnknown,
      passedWithRetry: passed.filter(r => r.retried).length },
    flows: Array.from(entries.values(), summarizeFlow),
    launch: { afterStop: launchStats(launches.filter(e => e.afterStop)), other: launchStats(launches.filter(e => !e.afterStop)) },
    environments: Array.from(profiles, ([key, { rounds: numbers, value }]) => {
      const group = numbers.map(n => rounds[n - 1]).filter(r => r.status === 'passed');
      // Report only normalized device fields and digest prefixes. Test-data names stay local.
      return { key, rounds: numbers, passed: group.length, timings: distribution(group.map(r => r.elapsedMs)),
        devices: value.devices, hap: value.hapSha256.slice(0, 12), runner: value.runnerSha256.slice(0, 12) };
    }),
  };
  return { result, signature, variables: first.variables, targets: first.targets, assignment: first.shards, environment };
}

export async function analyzeSeries({ input, baseline = [], expected, context: environmentFile, vary }) {
  requireValue(Array.isArray(input) && Array.isArray(baseline), 'Pass batch summary files.');
  if (expected !== undefined) {
    requireValue(Number.isSafeInteger(expected) && expected >= 1 && expected <= 100 &&
      input.length === expected && (!baseline.length || baseline.length === expected),
    'The expected number of batches was not supplied for each group.');
  }
  const seen = new Set();
  const context = await readContext(environmentFile, vary, baseline.length > 0);
  if (context) requireValue(context.profiles.size === input.length + baseline.length,
    'Provide exactly one environment record per batch.');
  const current = await cohort(input, seen, 'Current', context);
  const previous = baseline.length ? await cohort(baseline, seen, 'Baseline', context) : null;
  const differences = [];
  let comparison = null;
  if (previous) {
    const a = current.result, b = previous.result;
    const reasons = new Set([...a.warnings, ...b.warnings]);
    const samePositions = isDeepStrictEqual(current.targets, previous.targets);
    if (a.mode !== b.mode || !isDeepStrictEqual(current.signature, previous.signature)) reasons.add('DIFFERENT_WORK');
    if (current.variables !== previous.variables) reasons.add('DIFFERENT_VARIABLES');
    if (a.mode === 'all' && !samePositions) reasons.add('DIFFERENT_REPLICAS');
    if (context) {
      if (!samePositions) reasons.add('DIFFERENT_POSITIONS');
      if (a.environments.length === 1 && b.environments.length === 1) {
        differences.push(...differentFields(current.environment, previous.environment));
        if (!isDeepStrictEqual(current.assignment, previous.assignment)) differences.push('assignment');
        if (differences.some(field => field !== context.vary)) reasons.add('UNDECLARED_CHANGE');
        if (context.vary && !differences.includes(context.vary)) reasons.add('MISSING_VARIATION');
      }
    }
    if (a.batches !== b.batches || a.batches < 3) reasons.add('SAMPLE_COUNT');
    if (!b.timings?.medianMs || !a.timings?.medianMs) reasons.add('NO_MEDIAN');
    const deltaMs = reasons.size ? null : a.timings.medianMs - b.timings.medianMs;
    comparison = { samePositions, reasons: [...reasons].sort(), deltaMs,
      deltaPercent: deltaMs === null ? null : Number((100 * deltaMs / b.timings.medianMs).toFixed(2)) };
  }
  return { protocol: 'maestro.harmonyos.shard-series', schemaVersion: 1, verified: true,
    context: context ? { source: 'declared', sha256: context.digest, vary: context.vary, differences }
      : { source: 'receipts-only' },
    current: current.result, baseline: previous?.result ?? null, comparison };
}
