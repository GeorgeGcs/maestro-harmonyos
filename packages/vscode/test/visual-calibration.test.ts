import * as assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { calibrationQuery, parseCalibration, parseThreshold } from '../src/visual-calibration';

const root = path.resolve('screens');
const query = calibrationQuery(root, '0.png', ['1.png'], ['2.png'], 95);
// Two masks from harmonyos-calibrate on 10x10 PNGs.
const report = {
  baseline: '0.png', width: 10, height: 10, threshold: 95, currentSeparates: true,
  protocol: 'maestro.harmonyos.calibration', schemaVersion: 1, range: { lowerExclusive: 90, upperInclusive: 95 },
  samples: [
    { file: '1.png', group: 'normal', matchPercent: 95, matched: true, differentPixels: 5,
      maskPng: 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKAQAAAAClSfIQAAAADUlEQVR4XmP4wYAHAAAcNgD5eo/DtwAAAABJRU5ErkJggg==' },
    { file: '2.png', group: 'changed', matchPercent: 90, matched: false, differentPixels: 10,
      maskPng: 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKAQAAAAClSfIQAAAADklEQVR4XmP4f4ABNwAAMgEBwNBYQVYAAAAASUVORK5CYII=' },
  ],
};

test('calibration keeps file identities and only accepts finite decimal percentages', () => {
  assert.equal(parseThreshold(' .95 '), 0.95);
  assert.equal(parseThreshold('0'), 0);
  assert.equal(parseThreshold('1e2'), 100);
  for (const bad of ['', '  ', '100%', 'NaN', 'Infinity', '100.001', '-1', '0x10']) assert.equal(parseThreshold(bad), undefined);
  const q = calibrationQuery(root, path.join(root, '基准.png'), ['正常/a.png'], ['改变/a.png'], 95.1);
  assert.deepEqual(q, { baseline: '基准.png', normal: ['正常/a.png'], changed: ['改变/a.png'], threshold: 95.1 });
  for (const file of ['../bad.png', 'x/../1.png', '0.png', '2.jpg']) {
    assert.throws(() => calibrationQuery(root, '0.png', ['1.png'], [file], 95));
  }
  assert.throws(() => calibrationQuery(root, '0.png', [], ['2.png'], 95));
  assert.throws(() => calibrationQuery(root, '0.png', ['1.png'], Array(16).fill('2.png'), 95));
  assert.throws(() => calibrationQuery(root, '0.png', ['1.png'], ['2.png'], NaN));
});

test('region calibration uses the effective pixel count and rejects partial or unrequested profiles', () => {
  const parse = (r: object, regions = true) => parseCalibration(
    { code: 0, stdout: JSON.stringify(r), output: '' }, { ...query, regions });
  const valid = { ...report, comparedPixels: 80, regionsSha256: 'c'.repeat(64),
    samples: report.samples.map((sample, i) => ({ ...sample, differentPixels: i ? 8 : 4 })) };
  assert.equal(parse(valid).comparedPixels, 80);
  for (const patch of [{ comparedPixels: 100 }, { comparedPixels: 0 }, { comparedPixels: 101 },
    { regionsSha256: 'not-a-digest' }, { regionsSha256: undefined }, { comparedPixels: null }]) {
    assert.throws(() => parse({ ...valid, ...patch }));
  }
  assert.throws(() => parse(report));
  assert.throws(() => parse(valid, false));
});

test('reject mixed samples, rounded endpoints, mismatched masks and invalid output', () => {
  const parse = (r: object) => parseCalibration({ code: 0, stdout: JSON.stringify(r), output: '' }, query);
  const actual = parse(report);
  assert.ok(actual.currentSeparates);
  assert.deepEqual(actual.range, report.range);
  const [one, two] = report.samples;
  for (const patch of [
    { threshold: 100 }, { schemaVersion: 2 }, { baseline: '3.png' }, { samples: [two, one] }, { currentSeparates: false },
    { range: null }, { range: { lowerExclusive: 90.001, upperInclusive: 95 } }, { height: 11 },
    ...[{ matched: true }, { group: 'normal' }, { file: 'other.png' }, { matchPercent: 90.001 }, { differentPixels: -1 },
      { maskPng: 'file:///tmp/remote' }, { maskPng: 'aGVsbG8=' }, { maskPng: two.maskPng + '<script>' }]
      .map(partial => ({ samples: [one, { ...two, ...partial }] })),
  ]) assert.throws(() => parse({ ...report, ...patch }));
  const tie = parse({ ...report, range: null, currentSeparates: false,
    samples: [one, { ...one, file: two.file, group: two.group }] });
  assert.equal(tie.range, null);
  assert.throws(() => parseCalibration({ code: 0, stdout: '{}', output: '' }, query));
  assert.throws(() => parseCalibration({ code: 2, stdout: '', output: 'old binary' }, query), /更新配套 CLI/);
  assert.throws(() => parseCalibration({ code: 2, stdout: '', output: JSON.stringify({
    code: 'SIZE_MISMATCH', file: '2.png', message: 'Expected 10x10, found 10x11.',
  }) }, query), /2.png.*10x11.*10x10/);
});

test('the read-only preview distinguishes a missed change from a false alarm, including exact ties', async () => {
  const events: Record<string, () => void> = {};
  const bind = (name: string, fn: () => void) => { events[name] = fn; };
  const field = { valueAsNumber: 95, addEventListener: bind };
  const label = () => ({ textContent: '', classList: { toggle() {} } });
  const summary = label();
  const cells = [label(), label()];
  const rows = report.samples.map((sample, i) => ({
    dataset: { match: String(sample.matchPercent), group: sample.group }, querySelector: () => cells[i],
  }));
  const source = await readFile(path.join(__dirname, '../../media/calibration.js'), 'utf8');
  runInNewContext(source, {
    document: { querySelector: () => ({ addEventListener: bind }), querySelectorAll: () => rows,
      getElementById: (name: string) => name === 'threshold' ? field : summary }, queueMicrotask,
  });
  assert.deepEqual(cells.map(c => c.textContent), ['通过', '检出变化']);
  field.valueAsNumber = 90;
  events.input();
  assert.match(summary.textContent, /漏检 1/);
  field.valueAsNumber = 95.00001;
  events.input();
  assert.match(summary.textContent, /误报 1/);
  field.valueAsNumber = NaN;
  events.input();
  assert.ok(cells.every(c => c.textContent === '—'));
  field.valueAsNumber = 95;
  events.reset();
  await Promise.resolve();
  assert.match(summary.textContent, /可以区分/);
});
