import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { probePlatform } from '../probe-harmonyos-platform.mjs';

const options = { hdc: path.resolve('hdc'), device: 'fixture-device', expect: 'openharmony', imageRef: 'fixture-image' };
const sources = {
  'param get const.product.os.dist.name': 'OpenHarmony',
  'param get const.product.software.version': 'Example 5.0.2.1',
  'param get const.ohos.apiversion': '14',
  'param get const.product.devicetype': 'tablet',
  'aa help': ' start example',
  'bm help': ' dump example',
  'hidumper -ls': 'WindowManagerService',
  'uitest help': 'screenCap\ndumpLayout\n  -e extended\nuiInput\n  click/doubleClick\n  swipe/drag\n  text <text>',
};
function fixture(changes = {}) {
  const seen = new Set();
  const read = async (hdc, args) => {
    assert.equal(hdc, options.hdc);
    assert.deepEqual(args.slice(0, 3), ['-t', options.device, 'shell']);
    const command = args.slice(3).join(' ');
    seen.add(command);
    if (changes[command] === false) throw new Error('fixture-private-error');
    return changes[command] ?? sources[command];
  };
  return { read, seen };
}

test('an OpenHarmony fixture reports tool hints and never claims a functional UI test', async () => {
  const { read, seen } = fixture();
  const result = await probePlatform(options, read);
  assert.deepEqual([...seen].sort(), Object.keys(sources).sort());
  assert.equal(result.status, 'inspected');
  assert.equal(result.hints.extendedLayout, true);
  assert.equal(result.identity.kind, 'tablet');
  assert.equal(result.uiExecution, 'not-run');
  assert.ok(!JSON.stringify(result).includes(options.device));
});

test('a HarmonyOS distribution with an OpenHarmony string, phone form factor or emulator remains distinct', async () => {
  const { read } = fixture({
    'param get const.product.os.dist.name': 'HarmonyOS',
    'param get const.product.software.version': 'emulator 6.0.0.130 OpenHarmony',
    'param get const.product.devicetype': 'phone',
    'uitest help': sources['uitest help'].replace('-e', '-i') + '\nother\n  -e unrelated',
  });
  const result = await probePlatform(options, read);
  assert.equal(result.status, 'distribution-mismatch');
  assert.equal(result.identity.kind, 'emulator');
  assert.equal(result.identity.version, '6.0.0.130');
  assert.equal(result.hints.extendedLayout, false);
});

test('ambiguous distribution, unsupported commands and transport errors fail closed without logging raw data', async () => {
  const { read } = fixture({ 'param get const.product.os.dist.name': 'vendor/OpenHarmony',
    'param get const.product.software.version': 'build fixture-private', 'uitest help': false,
    'param get const.ohos.apiversion': '14a' });
  const result = await probePlatform(options, read);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.identity.distribution, 'unknown');
  assert.equal(result.identity.api, null);
  assert.equal(result.identity.version, null);
  assert.ok(result.missing.includes('layout') && result.unavailable.includes('uitest'));
  assert.ok(!JSON.stringify(result).includes('fixture-private'));
});

test('reject unbound probes, private download URLs and platform guesses before invoking HDC', async () => {
  const { read, seen } = fixture();
  for (const bad of [{ imageRef: 'https://example.test/file?token=x' }, { device: '' }, { expect: 'guess' }, { hdc: './hdc' }]) {
    await assert.rejects(probePlatform({ ...options, ...bad }, read));
  }
  assert.equal(seen.size, 0);
});
