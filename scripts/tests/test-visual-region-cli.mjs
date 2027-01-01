import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const java = process.env.MAESTRO_TEST_JAVA;
const cli = process.env.MAESTRO_TEST_CLI_DIRECTORY || process.env.MAESTRO_TEST_CLI;

test('installed CLI checks the same regions in calibration and Flow dependencies', {
  skip: !java || !cli, timeout: 180_000,
}, async t => {
  const root = await fs.mkdtemp(path.join(process.env.MAESTRO_TEST_TEMP || tmpdir(), 'image-check-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.cp(fileURLToPath(new URL('../../examples/visual-regression/regions', import.meta.url)), root, { recursive: true });
  const profile = path.join(root, 'approved.png.regions.json');
  const original = await fs.readFile(profile);
  const run = (args, mode, status) => {
    const child = spawnSync(java, ['-Dfile.encoding=UTF-8', '--class-path', path.resolve(cli, 'lib', '*'),
      'maestro.cli.AppKt', '--platform', 'harmonyos', ...args], {
      cwd: root, windowsHide: true, timeout: 35_000, encoding: 'utf8',
      env: { ...process.env, MAESTRO_HARMONYOS_VISUAL_REGIONS: mode, MAESTRO_HARMONYOS_HDC: path.join(root, 'missing'),
        MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true', MAESTRO_DISABLE_UPDATE_CHECK: 'true' },
    });
    if (child.error) throw child.error;
    assert.equal(child.status, status, child.stderr + child.stdout.slice(0, 500));
    return JSON.parse(child.stdout);
  };
  const result = run(['harmonyos-calibrate', '--root', '.', '--baseline', 'approved.png', '--normal', 'unchanged.png',
    '--changed', 'changed.png', '--threshold', '99', '--regions', '--diffs'], 'off', 0);
  assert.equal(result.regionsSha256, createHash('sha256').update(original).digest('hex'));
  assert.equal(result.comparedPixels, 7600);
  assert.deepEqual(result.samples.map(s => [s.matched, s.differentPixels]), [[true, 0], [false, 3482]]);
  assert.ok(Math.abs(result.samples[1].matchPercent - 100 * (1 - 3482 / 7600)) < 1e-8);
  assert.ok(result.samples[1].maskPng.startsWith('iVBOR'));
  const args = ['harmonyos-check', '--format', 'json', '--', 'sample.yaml'];
  await fs.writeFile(path.join(root, 'sample.yaml'), 'appId: org.example.demo\n---\n- assertScreenshot:\n    path: approved.png\n');
  const checked = run(args, 'required', 0);
  assert.equal(checked.status, 'passed');
  assert.equal(path.basename(checked.assets.find(a => a.kind === 'regions').path), path.basename(profile));
  await fs.writeFile(profile, JSON.stringify({ ...JSON.parse(original), imageSha256: '0'.repeat(64) }));
  assert.ok(run(args, 'required', 1).diagnostics.some(d => d.code === 'INVALID_REGIONS'));
  await fs.unlink(profile);
  assert.ok(run(args, 'required', 1).diagnostics.length);
  assert.deepEqual(run(args, 'off', 0).assets.map(a => a.kind), ['screenshot']);
});
