import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkFlowResult, freezeAssets, freezeFlowChecks, verifyFlowChecks } from '../validation/flow-check.mjs';
import { hashFile } from '../validation/io.mjs';

const passed = { protocol: 'maestro.harmonyos.flow-check', schemaVersion: 1, status: 'passed', diagnostics: [], assets: [] };
const warning = { severity: 'warning', code: 'DYNAMIC_REFERENCE', message: 'runtime', file: path.resolve('main.yaml'), line: 1 };

async function fixture(t) {
  const parent = path.resolve('artifacts/ci-flow-check-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  t.after(async () => {
    assert.equal(path.dirname(root), parent);
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

test('a broken or inconsistent result is never accepted as a legacy CLI or deferred check', async () => {
  const image = { kind: 'screenshot', path: warning.file };
  for (const result of [null, undefined, {}, { ...passed, schemaVersion: 2 }, { ...passed, status: 'unknown' },
    { ...passed, extra: true }, { ...passed, assets: [image, image] }, { ...passed, assets: [{ ...image, sha256: 'not in v1' }] },
    { ...passed, status: 'deferred' }, { ...passed, diagnostics: [warning] },
    { ...passed, status: 'deferred', diagnostics: [{ ...warning, line: 0 }] },
    { ...passed, status: 'deferred', diagnostics: [{ ...warning, severity: 'error' }] },
    { ...passed, assets: [{ kind: 'script', path: warning.file }] }, { ...passed, assets: [{ kind: 'media', path: 'relative.png' }] },
    { ...passed, status: 'error', diagnostics: [{ ...warning, severity: 'error' }] }]) {
    assert.throws(() => checkFlowResult(result));
  }
  const flows = [{ path: warning.file }];
  await assert.rejects(freezeFlowChecks(process.cwd(), flows, undefined));
  await assert.rejects(freezeFlowChecks(process.cwd(), flows, [{ path: path.resolve('other.yaml'), result: passed }]));
  assert.deepEqual(await freezeFlowChecks(process.cwd(), flows, null), []);
  await verifyFlowChecks({}, {}, undefined); // Historical plans did not have checks or assets.
  await assert.rejects(verifyFlowChecks({}, { flowChecks: null, assets: [] }, undefined), /differ/);
});

test('same-file references are frozen once while duplicate manual input, links and escapes are refused', async t => {
  const root = await fixture(t), file = path.join(root, 'image.png');
  await fs.writeFile(file, 'reference');
  const assets = [{ kind: 'screenshot', path: file }, { kind: 'media', path: file }];
  const files = await freezeAssets(root, assets, ['./image.png']);
  assert.deepEqual(files, [{ path: file, kinds: ['screenshot', 'media', 'manual'], sha256: await hashFile(file) }]);
  await assert.rejects(freezeAssets(root, [], ['image.png', './image.png']), /Duplicate/);
  await assert.rejects(freezeAssets(root, [], [file]), /relative/);
  await assert.rejects(freezeAssets(root, [], ['../private']), /escapes/);
  await assert.rejects(freezeAssets(root, [{ kind: 'media', path: path.resolve(root, '../private') }]), /escapes/);
  const folder = path.join(root, 'sub'), link = path.join(root, 'alias');
  await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'file'), 'target');
  await fs.symlink(folder, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(freezeAssets(root, [{ kind: 'media', path: path.join(link, 'file') }]), /link/);
  await assert.rejects(freezeAssets(root, [], ['alias/file']), /link/);
});

test('the count, per-file and combined asset budgets include automatic and manual files', async t => {
  const root = await fixture(t);
  const media = n => ({ path: path.join(root, `sample-${n}.png`), kind: 'media' });
  await assert.rejects(freezeAssets(root, Array.from({ length: 128 }, (_, n) => media(n)), ['extra.png']), /count/);
  await fs.writeFile(media(0).path, 'x'); await fs.truncate(media(0).path, 4 * 1024 * 1024 + 1);
  await assert.rejects(freezeAssets(root, [media(0)]), /bounded/);
  const assets = Array.from({ length: 8 }, (_, n) => media(n));
  for (const asset of assets) {
    await fs.writeFile(asset.path, 'x'); await fs.truncate(asset.path, 4 * 1024 * 1024);
  }
  await fs.writeFile(path.join(root, 'extra'), 'x');
  await assert.rejects(freezeAssets(root, assets, ['extra']), /total budget/);
});
