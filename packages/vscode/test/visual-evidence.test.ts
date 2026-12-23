import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { test } from 'node:test';
import { replayEvidence, replayFileHash, stepImages } from '../src/replay-evidence';
import { saveBaseline } from '../src/visual-baseline';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

test('pairs only indexed, verified PNGs in the same failed step, relative directory and command stem', async t => {
  const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-visual-'));
  t.after(() => fs.rm(artifactsDir, { recursive: true, force: true }));
  const attemptDir = path.join(artifactsDir, 'run', 'attempt');
  const prefix = 'flows/a/assert-screenshot/step-007-assertScreenshot-screen';
  const other = 'flows/b/assert-screenshot/step-007-assertScreenshot-screen';
  const another = 'flows/a/assert-screenshot/step-008-assertScreenshot';
  const entry = (file: string, phase = 'failure') =>
    ({ kind: 'screenshot', phase, path: file, state: 'available', sha256: replayFileHash(png) });
  const expected = entry(prefix + '-expected.png');
  const actual = entry(prefix + '-actual.png');
  const diff = entry(prefix + '-diff.png');
  const before = entry('before.png', 'before'), failure = entry('failure.png');
  const second = entry(other + '-actual.png'), extra = entry(another + '-actual.png');
  for (const item of [before, expected, actual, diff, failure, second, extra]) {
    const file = path.join(attemptDir, item.path);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, png);
  }
  const writeDoc = (name: string, kind: string, data: object) => fs.writeFile(path.join(attemptDir, name),
    JSON.stringify({ protocol: 'maestro.harmonyos.agent', schemaVersion: 1, kind, data: { runId: 'run', attemptId: 'attempt', ...data } }));
  await writeDoc('result.json', 'runResult', { failedStepId: 'target' });
  const resolve = async (evidence: object[], status = 'failed') => {
    await writeDoc('evidence-index.json', 'evidenceIndex', { entries: [
      { stepId: 'previous', status: 'failed', evidence: [actual, diff] },
      { stepId: 'target', status, evidence: [...evidence, before, failure] },
    ] });
    const { links } = await replayEvidence({ artifactsDir, attemptDir });
    const images = await stepImages(links);
    assert.deepEqual(images.images.map(item => item?.label), ['步骤截图（执行前）', '步骤截图（失败时）']);
    return images;
  };
  const trio = await resolve([actual, diff, expected]);
  assert.deepEqual(trio.comparison?.map(item => item.label), ['基准图', '实际图', '差异图']);
  assert.match(trio.note!, /白色像素/);
  const pair = await resolve([actual, expected]);
  assert.deepEqual(pair.comparison?.map(item => item.label), ['基准图', '实际图']);
  assert.equal(pair.note, undefined);
  assert.equal((await resolve([])).note, undefined);
  const legacy = await resolve([diff]);
  assert.equal(legacy.note, undefined);
  assert.equal(legacy.comparison, undefined);
  assert.equal((await resolve([{ ...diff, phase: 'after' }])).note, undefined);
  assert.equal((await resolve([expected, second, extra])).comparison, undefined);
  assert.equal((await resolve([expected, actual], 'passed')).comparison, undefined);
  assert.equal((await resolve([expected, actual, actual])).comparison, undefined);
  assert.equal((await resolve([expected, { ...actual, phase: 'after' }])).comparison, undefined);
  assert.equal((await resolve([expected, { ...actual, path: '../' + actual.path }])).comparison, undefined);
  const badDiff = await resolve([actual, expected, { ...diff, sha256: '0'.repeat(64) }]);
  assert.equal(badDiff.comparison?.length, 2);
  assert.match(badDiff.note!, /核验/);
  await fs.appendFile(path.join(attemptDir, actual.path), 'changed');
  assert.equal((await resolve([actual, expected, diff])).comparison, undefined);
});

test('baseline saving requires a separate path, explicit overwrite and an unchanged destination outside the report', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-baseline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const report = path.join(root, 'history'), source = path.join(report, 'actual.png');
  const target = path.join(root, '基准.png');
  await fs.mkdir(report);
  await fs.writeFile(path.join(report, 'evidence-index.json'), '{}');
  await fs.writeFile(source, png);
  const unexpected = async () => assert.fail('Overwrite confirmation should not be requested');
  assert.equal(await saveBaseline(source, target, unexpected), true);
  assert.deepEqual(await fs.readFile(target), png);
  await fs.writeFile(target, 'old');
  assert.equal(await saveBaseline(source, target, async () => false), false);
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  await assert.rejects(saveBaseline(source, target, async () => { await fs.writeFile(target, 'changed'); return true; }), /已变化/);
  assert.equal(await fs.readFile(target, 'utf8'), 'changed');
  assert.equal(await saveBaseline(source, target, async () => true), true);
  assert.deepEqual(await fs.readFile(target), png);
  await assert.rejects(saveBaseline(source, path.join(report, 'expected.png'), unexpected), /运行证据/);
  const alias = path.join(root, 'alias');
  await fs.symlink(report, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(saveBaseline(source, path.join(alias, 'expected.png'), unexpected), /运行证据/);
  await assert.rejects(saveBaseline(target, target, unexpected), /原图/);
  await assert.rejects(saveBaseline(source, path.join(root, 'example.yaml'), unexpected), /png/);
  const invalid = path.join(root, 'bad.png');
  await fs.writeFile(invalid, png.subarray(0, 24));
  await assert.rejects(saveBaseline(invalid, target, async () => true), /完整的 PNG/);
  assert.deepEqual(await fs.readFile(target), png);
  assert.deepEqual(await fs.readFile(source), png);
  assert.ok(!(await fs.readdir(root)).some(file => file.endsWith('.tmp')));
});
