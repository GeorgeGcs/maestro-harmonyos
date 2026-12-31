// Run with Node.js 22.12+. The CSV contains only numbers, group names and JUnit digests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lines = readFileSync(new URL('results.csv', import.meta.url), 'utf8').trimEnd().split(/\r?\n/);
const fields = lines.shift().split(',');
assert.equal(new Set(fields).size, fields.length);
const data = lines.map((line, index) => {
  const values = line.split(',');
  assert.equal(values.length, fields.length, 'Invalid column count on row ' + (index + 2));
  const row = {};
  for (const [i, key] of fields.entries()) {
    const value = values[i];
    if (['group', 'arm', 'junit'].includes(key)) row[key] = value;
    else if (value !== '') {
      assert.match(value, /^\d+(?:\.\d+)?$/);
      row[key] = Number(value);
      assert.ok(Number.isFinite(row[key]));
    }
  }
  return row;
});
const groups = {
  valid: ['totalMs', 'jvm'],
  invalid: ['totalMs', 'jvm'],
  solo: ['totalMs', 'batchMs', 'flowMs', 'tapMs', 'launchMs', 'layoutMs', 'shotMs', 'layouts', 'hdc', 'receive', 'remove'],
  dual: ['totalMs', 'batchMs', 'outsideMs', 'prepMs', 'insideMs', 'cleanupMs', 'wrapperMs', 'hdc', 'receive', 'remove'],
};
const pairs = 20;
assert.equal(data.length, pairs * 2 * Object.keys(groups).length);
const median = values => (values[pairs / 2 - 1] + values[pairs / 2]) / 2;
const p95 = values => values[Math.ceil(pairs * 0.95) - 1];
const round = ms => Math.round(ms * 1000) / 1000;
for (const [group, columns] of Object.entries(groups)) {
  const rows = data.filter(r => r.group === group);
  assert.equal(rows.length, pairs * 2);
  const dual = group === 'dual';
  const device = dual || group === 'solo';
  for (const [index, row] of rows.entries()) {
    assert.equal(row.pair, Math.floor(index / 2) + 1);
    assert.equal(row.order, index % 2 + 1);
    assert.equal(row.arm, 'ABBA'[index % 4]);
    assert.ok(row.totalMs > 0);
    if (!device) {
      assert.equal(row.jvm, group === 'invalid' && row.arm === 'A' ? 2 : 1);
      continue;
    }
    assert.equal(row.released, dual ? 2 : 1);
    assert.equal(row.tests, dual ? 5 : 1);
    assert.equal(row.firstPass, row.tests);
    assert.equal(row.images, dual ? 6 : 1);
    assert.equal(row.capture, row.images);
    assert.equal(row.inputs, dual ? 25 : 2);
    assert.ok(row.batchMs > 0 && row.totalMs >= row.batchMs);
    assert.match(row.junit, /^[0-9a-f]{64}$/);
    if (dual) {
      row.outsideMs = row.totalMs - row.batchMs;
      row.insideMs = row.commandMs - row.batchMs;
      row.wrapperMs = row.totalMs - row.commandMs - row.prepMs - row.cleanupMs;
      assert.ok(row.wrapperMs >= 0 && row.insideMs >= 0);
    }
  }
  const a = rows.filter(r => r.arm === 'A');
  const b = rows.filter(r => r.arm === 'B');
  console.log(group);
  for (const column of columns) {
    const [x, y] = [a, b].map(arm => arm.map(r => r[column]).sort((i, j) => i - j));
    assert.ok(x.concat(y).every(Number.isFinite), column);
    const wins = b.filter((row, i) => row[column] < a[i][column]).length;
    const reduction = median(x) > 0 ? round(100 * (1 - median(y) / median(x))) : null;
    console.log(column, { a:round(median(x)), b:round(median(y)), reduction, p95A:p95(x), p95B:p95(y), lowerB:wins });
  }
  if (device) {
    const sum = (list, field) => list.reduce((n, row) => n + row[field], 0);
    console.log('both arms', { tests:sum(rows,'tests'), images:sum(rows,'images'), releases:sum(rows,'released') });
    console.log('B only', { same:sum(b,'firstSame'), other:sum(b,'firstOther') });
  }
}
