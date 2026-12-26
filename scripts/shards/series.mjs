import { isDeepStrictEqual } from 'node:util';
import { loadBatch } from './results.mjs';
import { requireValue } from '../validation/io.mjs';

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

// Keep at most one full archive in memory. Identity is checked across both sides, even for a renamed copy.
async function cohort(files, seen, label) {
  requireValue(files.length > 0 && files.length <= 100, 'Use 1 to 100 batches per group.');
  const rounds = [], entries = new Map(), transport = emptyCounts(), warnings = new Set();
  let first;
  for (const [round, file] of files.entries()) {
    const slot = [];
    const data = await loadBatch(file, true, receipt => {
      for (const id of [receipt.run, receipt.attempt]) {
        requireValue(!seen.has(id), 'A run or attempt is repeated. Do not count a copied archive twice.');
        seen.add(id);
      }
      slot.push(receipt);
    });
    const fail = hint => { throw new Error(label + ' batch ' + (round + 1) + ': ' + hint); };
    if (new Set(slot.map(s => s.full)).size !== 1) fail('different Flow environments across devices.');
    const scope = {
      mode: data.mode, environment: slot[0].full, variables: slot[0].inputs, targets: slot.map(s => s.target),
      shards: data.shards.map(s => s.flows.map(f => [f.file, f.sha256, f.dependenciesSha256, f.unresolved])),
    };
    if (first && !isDeepStrictEqual(scope, first)) {
      fail('inputs, execution order, environment or target positions changed. Use separate groups.');
    }
    first = scope;
    const metrics = emptyCounts();
    const starts = data.shards.map(s => s.startMs);
    const last = Math.max(...data.shards.map(s => s.startMs + s.runMs));
    let retried = false;
    for (const shard of data.shards) {
      add(metrics, shard.evidence.totals);
      if (shard.evidence.retryObserved) retried = true;
      const stats = shard.evidence.totals;
      if (!stats.steps || stats.unconfirmed || stats.timed !== stats.steps || stats.incomplete) warnings.add('PARTIAL_TRACE');
      for (const flow of shard.flows) {
        if (flow.unresolved) warnings.add('DYNAMIC_INPUT');
        const key = keyOf(data.mode, flow);
        if (!entries.has(key)) entries.set(key, { file: flow.file, index: shard.index, samples: [], failures: [] });
        const item = entries.get(key);
        if (flow.status === 'passed') item.samples.push(flow.elapsedMs);
        else item.failures.push(round + 1);
      }
    }
    if (data.status !== 'passed') warnings.add('FAILED_BATCH');
    if (retried || metrics.retryTaps) warnings.add('RETRY_OBSERVED');
    if (metrics.fallbackOk || metrics.fallbackFailed || metrics.hdcFailed || metrics.rpcFailed) warnings.add('TRANSPORT_CHANGE');
    add(transport, metrics);
    rounds.push({ number: round + 1, status: data.status, elapsedMs: data.elapsedMs,
      executions: data.executions, passed: data.totals.passed, failed: data.totals.failed,
      startMs: Math.min(...starts), startSkewMs: Math.max(...starts) - Math.min(...starts),
      runWindowMs: last - Math.min(...starts), tailMs: data.elapsedMs - last,
      retried, transport: metrics });
  }
  const passed = rounds.filter(r => r.status === 'passed');
  // This signature describes the test inputs, not the partition made by the scheduler.
  const signature = first.mode === 'split' ? first.shards.flat().map(v => JSON.stringify(v)).sort() : first.shards;
  const result = {
    mode: first.mode, devices: first.targets.length, batches: rounds.length, passed: passed.length,
    failed: rounds.length - passed.length, retried: rounds.filter(r => r.retried).length,
    timings: distribution(passed.map(r => r.elapsedMs)), transport, warnings: [...warnings].sort(), rounds,
    flows: Array.from(entries.values(), entry => ({ file: entry.file, index: entry.index,
      failures: entry.failures, timings: distribution(entry.samples) })),
  };
  return { result, signature, variables: first.variables, targets: first.targets };
}

export async function analyzeSeries({ input, baseline = [], expected }) {
  requireValue(Array.isArray(input) && Array.isArray(baseline), 'Pass batch summary files.');
  if (expected !== undefined) {
    requireValue(Number.isSafeInteger(expected) && expected >= 1 && expected <= 100 &&
      input.length === expected && (!baseline.length || baseline.length === expected),
    'The expected number of batches was not supplied for each group.');
  }
  const seen = new Set();
  const current = await cohort(input, seen, 'Current');
  const previous = baseline.length ? await cohort(baseline, seen, 'Baseline') : null;
  let comparison = null;
  if (previous) {
    const a = current.result, b = previous.result;
    const reasons = new Set([...a.warnings, ...b.warnings]);
    const samePositions = isDeepStrictEqual(current.targets, previous.targets);
    if (a.mode !== b.mode || !isDeepStrictEqual(current.signature, previous.signature)) reasons.add('DIFFERENT_WORK');
    if (current.variables !== previous.variables) reasons.add('DIFFERENT_VARIABLES');
    if (a.mode === 'all' && !samePositions) reasons.add('DIFFERENT_REPLICAS');
    if (a.batches !== b.batches || a.batches < 3) reasons.add('SAMPLE_COUNT');
    if (!b.timings?.medianMs || !a.timings?.medianMs) reasons.add('NO_MEDIAN');
    const deltaMs = reasons.size ? null : a.timings.medianMs - b.timings.medianMs;
    comparison = { samePositions, reasons: [...reasons].sort(), deltaMs,
      deltaPercent: deltaMs === null ? null : Number((100 * deltaMs / b.timings.medianMs).toFixed(2)) };
  }
  return { protocol: 'maestro.harmonyos.shard-series', schemaVersion: 1, verified: true,
    current: current.result, baseline: previous?.result ?? null, comparison };
}
