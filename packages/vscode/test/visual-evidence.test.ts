import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { replayEvidence, replayFileHash, stepImages } from '../src/replay-evidence';
import { saveBaseline } from '../src/visual-baseline';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

test('corrupt image data with a valid chunk CRC cannot create or replace a baseline', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-png-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'broken.png'), target = path.join(root, 'baseline.png');
  const broken = Buffer.from(png);
  const idat = broken.indexOf('IDAT'), end = idat + 4 + broken.readUInt32BE(idat - 4);
  broken[idat + 4] = 0; // Invalid zlib header. IHDR, IEND and every chunk checksum remain intact.
  broken.writeUInt32BE(crc32(broken.subarray(idat, end)), end);
  await fs.writeFile(source, broken);
  await fs.writeFile(target, png);
  await assert.rejects(saveBaseline(source, target, async () => true), /完整的 PNG/);
  await assert.rejects(saveBaseline(source, path.join(root, 'new.png'), async () => true), /完整的 PNG/);
  assert.deepEqual(await fs.readFile(source), broken);
  assert.deepEqual(await fs.readFile(target), png);
  assert.deepEqual((await fs.readdir(root)).sort(), ['baseline.png', 'broken.png']);
});

test('baseline validation bounds file and decoded sizes and requires decodable scanlines', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-png-limit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.png'), target = path.join(root, 'baseline.png');
  await fs.writeFile(target, png);
  const reject = async (input: Buffer, reason: RegExp) => {
    await fs.writeFile(source, input);
    await assert.rejects(saveBaseline(source, target, async () => true), reason);
    assert.deepEqual(await fs.readFile(target), png);
    assert.deepEqual(await fs.readFile(source), input);
  };
  for (const [width, height] of [[16385, 1], [4097, 4096]]) {
    const huge = Buffer.from(png);
    huge.writeUInt32BE(width, 16);
    huge.writeUInt32BE(height, 20);
    huge.writeUInt32BE(crc32(huge.subarray(12, 29)), 29);
    await reject(huge, /尺寸超过/);
  }
  for (const raw of [Buffer.from([5, 0, 255]), Buffer.alloc(1024 * 1024)]) {
    // Both streams inflate successfully. The first has an invalid filter, the second exceeds a 1x1 budget.
    const compressed = deflateSync(raw);
    const chunk = Buffer.alloc(compressed.length + 12);
    chunk.writeUInt32BE(compressed.length);
    chunk.write('IDAT', 4);
    compressed.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    await reject(Buffer.concat([png.subarray(0, 33), chunk, png.subarray(-12)]), /完整的 PNG/);
  }
  await fs.truncate(source, 32 * 1024 * 1024 + 1);
  await assert.rejects(saveBaseline(source, target, async () => true), /32 MiB/);
  assert.deepEqual(await fs.readFile(target), png);
  assert.deepEqual((await fs.readdir(root)).sort(), ['baseline.png', 'source.png']);
});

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

test('step preview pairs the automatic frame instead of the explicit takeScreenshot output', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'maestro-frame-'));
  t.after(() => fs.rm(root,{ recursive:true, force:true }));
  const automatic = path.join(root,'screenshots','step-005-takeScreenshot.png');
  const explicit = path.join(root,'takeScreenshot','receipt.png');
  for (const file of [automatic,explicit]) {
    await fs.mkdir(path.dirname(file)); await fs.writeFile(file,png);
  }
  const links = [explicit,automatic].map(file => ({file,label:path.basename(file),sha256:replayFileHash(png),screenshotPhase:'after' as const}));
  const selected = await stepImages(links,{incomplete:false,after:{imageHash:replayFileHash(png)}});
  assert.equal(selected.images[0]?.label,path.basename(automatic));
  assert.equal((selected.images[0] as { side?: string }).side,'after');
  const unverified = await stepImages(links,{incomplete:true,after:{imageHash:'unverified'}});
  assert.ok(!('side' in unverified.images[0]!));
});
