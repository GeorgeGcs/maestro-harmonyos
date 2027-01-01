import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createRegions } from '../visual-regions.mjs';
import { checkFlowResult, freezeAssets } from '../validation/flow-check.mjs';
import { hashFile } from '../validation/io.mjs';

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'visual-regions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, '订单.png');
  await copyFile(new URL('../../examples/visual-regression/receipt/approved/status.png', import.meta.url), file);
  return { file, root };
}

test('bind a region to the original PNG, count overlapping masks once and freeze the dependency', async t => {
  const { file, root } = await setup(t);
  const before = await hashFile(file);
  const args = ['--image', file, '--include', '1,1,10,6', '--ignore', '2,1,3,2', '--ignore', '4,1,5,2'];
  const { output, compared } = await createRegions(args);
  assert.equal(compared, 46);
  const record = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(record.imageSha256, before);
  assert.deepEqual(record.ignore, [[2, 1, 3, 2], [4, 1, 5, 2]]);
  assert.equal(await hashFile(file), before);
  await assert.rejects(createRegions(args), { code: 'EEXIST' });
  const assets = checkFlowResult({ protocol: 'maestro.harmonyos.flow-check', schemaVersion: 1, status: 'passed',
    diagnostics: [], assets: [{ kind: 'screenshot', path: file }, { kind: 'regions', path: output }] });
  const frozen = await freezeAssets(root, assets);
  assert.equal(frozen.length, 2);
  assert.equal(frozen.find(f => f.kinds.includes('regions')).sha256, await hashFile(output));
});

test('an empty selection, overflow or an empty mask fails before writing anything', async t => {
  const { file } = await setup(t);
  for (const args of [[], ['--include', '1,-2,3,4'], ['--include', '0,0,99999,1'], ['--ignore', '0,0,0,2'],
    ['--include', '1,2,4,5', '--ignore', '1,2,4,5'], ['--include', '1,1,4,5', '--ignore', '0,0,2,2'],
    Array(33).fill(['--ignore', '0,0,1,1']).flat()]) {
    await assert.rejects(createRegions(['--image', file, ...args]));
  }
  await assert.rejects(readFile(file + '.regions.json'), { code: 'ENOENT' });
});
