// Reproduce the tables from the frozen, de-identified exports in this directory.
// To validate original archives, use scripts/shard-series.mjs with their context.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

const sum = values => values.reduce((total, value) => total + value, 0);
const percent = (before, after) => (100 * (before - after) / before).toFixed(2) + '%';
const seen = new Set();

const p95 = values => values.length < 20 ? null : [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];

async function csv(name) {
  const source = await readFile(new URL(name + '.csv', import.meta.url), 'utf8');
  // These fixed exports have no quoting or embedded commas.
  assert.ok(!source.includes('"'));
  const [header, ...rows] = source.trimEnd().split(/\r?\n/).map(line => line.split(','));
  assert.equal(header.length, new Set(header).size);
  return rows.map(cells => {
    assert.equal(cells.length, header.length);
    return Object.fromEntries(header.map((key, column) => [key, cells[column]]));
  });
}

function compare(label, pairs, key) {
  const a = pairs.map(([r]) => +r[key]);
  const b = pairs.map(([, r]) => +r[key]);
  assert.ok([...a, ...b].every(Number.isSafeInteger));
  const saved = a.map((ms, i) => ms - b[i]);
  console.log(label, '中位数 A/B', median(a), median(b), '中位数降幅', percent(median(a), median(b)),
    '合计节省', sum(saved), '总耗时降幅', percent(sum(a), sum(b)), '每对节省中位数', median(saved),
    'B 更快', saved.filter(ms => ms > 0).length + '/' + pairs.length);
}

for (const name of ['base', 'control', 'final']) {
  const rows = await csv(name);
  assert.equal(rows.length, 40);
  const byVersion = { A: [], B: [] };
  for (const [i, r] of rows.entries()) {
    assert.equal(r.version, 'ABBA'[i % 4]);
    assert.equal(+r.pair, Math.floor(i / 2) + 1);
    assert.equal(+r.position, 1 + i % 2);
    const notStarted = r.status === 'preflight';
    const digest = notStarted ? r.preflightSha256 : r.summarySha256;
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.ok(!seen.has(digest));
    seen.add(digest);
    assert.match(r.verified, /^[01]$/);
    assert.ok(Number.isSafeInteger(+r.wallMs) && +r.wallMs > 0);
    if (notStarted) {
      // The wrapper failed before either device received an execution.
      assert.ok(+r.exitCode && r.verified === '0');
      assert.deepEqual([r.batchMs, r.outsideBatchMs, r.summarySha256, r.recovery, r.flowPassed, r.junitCases],
        ['', '', '', 'not-started', '0', '0']);
    } else {
      assert.ok(+r.batchMs > 0 && +r.outsideBatchMs >= 0);
      assert.equal(+r.wallMs, +r.batchMs + +r.outsideBatchMs);
    }
    if (r.verified === '1') {
      assert.deepEqual([r.status, +r.exitCode, +r.flowPassed, +r.cleanAtExit, +r.png, +r.junitCases,
        +r.junitErrorsOrFailures, r.recovery], ['passed', 0, 5, 2, 6, 5, 0, 'none']);
    }
    byVersion[r.version].push(r);
  }
  const { A, B } = byVersion;
  const pairs = A.map((a, i) => [a, B[i]]).filter(([a, b]) => +a.verified && +b.verified);
  assert.ok(pairs.length);
  console.log(name, '通过批次 A/B', ...[A, B].map(group => sum(group.map(r => +r.verified))),
    '共同通过的配对', pairs.map(([r]) => r.pair).join(','));
  console.log('全部调用 P95，包含失败，毫秒', ...[A, B].map(group => p95(group.map(r => +r.wallMs))));
  for (const key of ['wallMs', 'batchMs', 'outsideBatchMs']) compare(key, pairs, key);
  for (const order of ['AB', 'BA']) {
    const subset = pairs.filter(([a]) => order[+a.position - 1] === 'A');
    if (subset.length) compare(order, subset, 'wallMs');
  }

  if (name === 'base') continue;
  const details = await csv(name + '-flows');
  const commands = await csv(name + '-commands');
  assert.equal(details.length, pairs.length * 2);
  assert.equal(commands.length, details.length);
  const paired = new Set(pairs.flat().map(r => r.summarySha256));
  for (const [i, r] of rows.filter(r => paired.has(r.summarySha256)).entries()) {
    const flow = details[i], calls = commands[i];
    for (const key of ['pair', 'version', 'summarySha256']) {
      assert.equal(flow[key], r[key]);
      assert.equal(calls[key], r[key]);
    }
    for (const key of ['position', 'wallMs', 'batchMs', 'outsideBatchMs']) assert.equal(flow[key], r[key]);
    assert.equal(+flow.beforeFirstMs + +flow.windowMs + +flow.afterLastMs, +r.batchMs);
    assert.ok(+flow.rpc > 0);
    assert.ok(+calls.hdcCalls >= +calls.tap + +calls.screenCapture + +calls.input);
  }
  console.log('成功取树总次数 RPC A/B',
    ...['A', 'B'].map(v => sum(details.filter(r => r.version === v).map(r => +r.rpc))));
  const byPair = pairs.map(([a, b]) => [a, b].map(r => details.find(d => d.summarySha256 === r.summarySha256)));
  for (const field of ['windowMs', '01-buttons', '02-dialogs', '03-input', '04-scroll', '05-hide-keyboard']) {
    compare(field, byPair, field);
  }
  for (const field of ['hdcCalls', 'processQuery', 'serviceQuery', 'tap', 'screenCapture']) {
    console.log(field, '每批次数中位数 A/B',
      ...['A', 'B'].map(v => median(commands.filter(r => r.version === v).map(r => +r[field]))));
  }
}
