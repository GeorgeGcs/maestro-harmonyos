import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { hapArgs, HapReceiptError, readHapSetting, verifyHapReceipt } from '../src/hap-preparation';

async function setup(t: import('node:test').TestContext) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'maestro hap-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, '示例 & demo.hap');
  await fs.writeFile(file, 'test');
  return { root, setting: { file, bundleId: 'org.example.counter', versionCode: 27, sha256: 'A'.repeat(64) } };
}

test('the ordinary Run path carries no HAP arguments and replacement is opt-in', async t => {
  const { root, setting } = await setup(t);
  assert.deepEqual(hapArgs(undefined, root), []);
  const args = hapArgs(await readHapSetting(setting), root);
  assert.deepEqual(args, ['--harmonyos-prepare-hap', setting.file, '--harmonyos-hap-bundle', setting.bundleId,
    '--harmonyos-hap-version-code', '27', '--harmonyos-hap-sha256', 'a'.repeat(64),
    '--harmonyos-hap-receipts', path.join(root, 'hap-receipts')]);
  assert.ok(hapArgs(await readHapSetting({ ...setting, replace: true }), root).includes('--harmonyos-hap-replace'));
});

test('reject invalid or unpinned preparation settings before starting any process', async t => {
  const { setting } = await setup(t);
  for (const change of [{ replace: 'false' }, { file: 'user.hap' }, { file: path.resolve('does-not-exist.hap') },
    { sha256: 'A'.repeat(63) }, { bundleId: '' }, { versionCode: 0 }, { versionCode: 1.2 }, { versionCode: '2' },
    { device: 'override' }, { args: ['--replace'] }]) {
    await assert.rejects(readHapSetting({ ...setting, ...change }));
  }
  await assert.rejects(readHapSetting(null));
});

test('success requires the receipt for this device, artifact and verified cleanup', async t => {
  const { root, setting } = await setup(t);
  const config = await readHapSetting(setting);
  const file = path.join(root, 'hap-receipts', 'device-1.json');
  const sample = { protocol: 'maestro.harmonyos.app-preparation', schemaVersion: 1, accepted: true,
    deviceIndex: 1, deviceIdSha256: createHash('sha256').update('device').digest('hex'), bundleId: setting.bundleId,
    versionCode: 27, sha256: config.sha256, status: 'installed', cleanup: 'complete', exitCode: 0,
    installationId: 'b'.repeat(64), errorCode: null };
  const verify = () => verifyHapReceipt(root, 'device', config);
  await assert.rejects(verify(), HapReceiptError);
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, JSON.stringify(sample));
  await verify();
  await assert.rejects(verifyHapReceipt(root, 'other', config), HapReceiptError);
  for (const extra of ['"extra":true', '"accepted":false', '"acc\\u0065pted":false']) {
    await fs.writeFile(file, '{' + extra + ',' + JSON.stringify(sample).slice(1));
    await assert.rejects(verify(), HapReceiptError);
  }
  for (const values of [{ deviceIndex: 2 }, { cleanup: 'unknown' }, { accepted: false }, { exitCode: 1 }, { sha256: '0'.repeat(64) },
    { versionCode: 29 }, { status: 'pending' }, { errorCode: 'failed' }, { installationId: null }, { bundleId: 'org.other' }]) {
    await fs.writeFile(file, JSON.stringify({ ...sample, ...values }));
    await assert.rejects(verify(), HapReceiptError);
  }
});
