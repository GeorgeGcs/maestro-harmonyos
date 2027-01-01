import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function readBatches(name) {
  const [header, ...lines] = readFileSync(new URL(name, import.meta.url), 'utf8').trim().split(/\r?\n/);
  const keys = header.split(',');
  const rows = lines.map(line => {
    const fields = line.split(',');
    assert.equal(fields.length, keys.length);
    return Object.fromEntries(keys.map((key, i) => {
      if (key === 'batch') return [key, fields[i]];
      if (key.endsWith('Sha256')) {
        assert.match(fields[i], /^[a-f0-9]{64}$/);
        return [key, fields[i]];
      }
      assert.match(fields[i], /^\d+$/);
      return [key, Number(fields[i])];
    }));
  });
  assert.deepEqual(rows.map(r => r.batch), ['A1', 'B1', 'B2', 'A2', 'A3', 'B3']);
  assert.equal(new Set(rows.map(r => r.junitSha256)).size, rows.length);
  for (const r of rows) {
    assert.equal(r.planSha256, rows[0].planSha256);
    assert.equal(r.stepsSha256, rows[0].stepsSha256);
    assert.deepEqual([r.flows, r.completed, r.skipped, r.screenshots, r.receipts, r.released],
      [6, 130, 0, 8, 30, 1], r.batch);
    assert(r.layouts > 0 && r.runMs > 0 && r.batchMs >= r.runMs && r.wallMs >= r.batchMs);
    assert.equal(r.planReused, Number(['B2', 'B3'].includes(r.batch)));
    assert.equal(r.coldStartMs > 0, r.batch === 'B1');
    assert.equal(r.shutdownMs > 0, r.batch === 'B3');
  }
  return rows;
}

const median = times => [...times].sort((a, b) => a - b)[1];
function compare(label, a, b) {
  assert(a > 0);
  console.log(label, a, b, ((1 - b / a) * 100).toFixed(2) + '%');
}

function show(rows) {
  const sides = ['A', 'B'].map(side => rows.filter(row => row.batch.startsWith(side)));
  console.log('指标、旧版 ms、新版 ms、缩短比例（负值为变慢）');
  for (const field of ['wallMs', 'batchMs', 'runMs', 'readyMs', 'tapMs', 'launchMs',
    'lookupMs', 'confirmMs', 'inputMs', 'settleMs', 'screenshotMs']) {
    compare(field, ...sides.map(side => median(side.map(r => r[field]))));
  }
  compare('三批合计含退出', ...sides.map(side => side.reduce((sum, r) => sum + r.wallMs + r.shutdownMs, 0)));
  const totals = f => sides.map(side => side.reduce((sum, r) => sum + f(r), 0));
  compare('三批报告内合计', ...totals(r => r.batchMs));
  compare('三批报告外合计', ...totals(r => r.wallMs + r.shutdownMs - r.batchMs));
  console.log('同序号新版更快的批数', sides[1].filter((r, i) => r.wallMs < sides[0][i].wallMs).length, '/ 3');
}

const rows = readBatches('results.csv');
const final = readBatches('final.csv');
for (const key of ['stepsSha256', 'planSha256']) {
  assert.equal(rows[0][key], final[0][key]);
}
console.log('常驻回放首次对照');
show(rows);
console.log('修复应用启动等待后，在同一台模拟器上重新对照');
show(final);
if (new URL(import.meta.url).protocol === 'file:') {
  const sampleFile = new URL('id-check.csv', import.meta.url);
  const samples = readFileSync(sampleFile, 'utf8').trim().split(/\r?\n/).slice(1).map(s => s.split(','));
  assert.deepEqual(samples.map(s => s[0] + s[1]), rows.flatMap(r => [r.batch + '1', r.batch + '2']));
  for (const side of ['A', 'B']) {
    const values = samples.filter(s => s[0].startsWith(side)).map(s => {
      assert.deepEqual(s.slice(3, 5), side === 'A' ? ['1', '0'] : ['0', '1']);
      assert.deepEqual(s.slice(6, 8), ['3', '1']);
      assert(Number(s[2]) > 0);
      return Number(s[2]);
    }).sort((a, b) => a - b);
    console.log('ID 定位', side, '中位耗时', (values[2] + values[3]) / 2000, 'ms');
  }
}
