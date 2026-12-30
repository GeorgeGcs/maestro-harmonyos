import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { composeFlow, parseDevices, parseSnapshot, validateAction } from '../src/protocol';
import { snapshot } from './snapshot';
import { previewSelectors } from '../src/selector-preview';
const geometry = require('../../media/geometry.js') as { pointInImage: (...args: unknown[]) => unknown; nodesAtPoint: (nodes: unknown[], point: unknown) => { nodeId: string }[] };
test('maps a scaled screenshot into physical pixels, retaining the system-bar offset', () => {
  assert.deepEqual(geometry.pointInImage(220, 310, { left: 10, top: 10, right: 430, bottom: 916.6666666666666 }, 1260, 2720), { x: 630, y: 900 });
  assert.equal(geometry.pointInImage(430, 310, { left: 10, top: 10, right: 430, bottom: 910 }, 1260, 2720), null);
  assert.equal(geometry.pointInImage(10, 10, { left: 10, top: 10, right: 10, bottom: 10 }, 1260, 2720), null);
  assert.equal(geometry.pointInImage(NaN, 10, { left: 0, top: 0, right: 10, bottom: 10 }, 1260, 2720), null);
});
test('chooses the smallest containing node and leaves explicit coordinate fallback available', () => {
  const root = { ...snapshot.nodes[0], nodeId: 'root', bounds: { left: 0, top: 0, right: 1260, bottom: 2720 } };
  assert.deepEqual(geometry.nodesAtPoint([root, snapshot.nodes[0]], { x: 150, y: 250 }).map(node => node.nodeId), ['0', 'root']);
  assert.deepEqual(geometry.nodesAtPoint(snapshot.nodes, { x: 700, y: 400 }), []);
});
test('rejects stale, unknown, out-of-screen and injected actions before transport', () => {
  assert.throws(() => validateAction({ type: 'tapOn', snapshotId: 'old', nodeId: '0' }, snapshot), /过期/);
  assert.throws(() => validateAction({ type: 'tapOn', snapshotId: 'frame-1', nodeId: 'missing' }, snapshot), /无效/);
  assert.throws(() => validateAction({ type: 'tapOn', snapshotId: 'frame-1', point: { x: 1260, y: 0 } }, snapshot), /无效/);
  assert.throws(() => validateAction({ type: 'back', shell: 'anything' }, snapshot), /无效/);
  assert.throws(() => validateAction({ type: 'takeScreenshot', name: 'screen.png' }, snapshot), /无效/);
  assert.deepEqual(validateAction({ type: 'takeScreenshot', name: 'screen_1-home' }, snapshot), { type: 'takeScreenshot', name: 'screen_1-home' });
  assert.throws(() => validateAction({ type: 'takeScreenshot', name: '../outside' }, snapshot), /无效/);
  assert.throws(() => validateAction({ type: 'inputText', text: 'x\0y' }, snapshot), /无效/);
  assert.deepEqual(validateAction({ type: 'inputText', text: '熊猫 "测试"\n${literal} 🐼' }, snapshot), { type: 'inputText', text: '熊猫 "测试"\n${literal} 🐼' });
});
test('layout status is optional and only accepts an identified transport and a reason code', () => {
  for (const backend of ['rpc', 'hdc-file', 'hdc-inline']) {
    const layout = { backend, reason: 'listener_missing' };
    assert.deepEqual(parseSnapshot({ ...snapshot, layout }).layout, layout);
  }
  for (const layout of [false, null, {}, { backend: 'ssh', reason: 'ok' }, { backend: 'rpc', reason: '<private>' }]) {
    assert.throws(() => parseSnapshot({ ...snapshot, layout }), /取树通道/);
  }
});

test('rejects malformed screenshots and duplicate node identities', () => {
  assert.deepEqual(parseSnapshot(snapshot), snapshot);
  assert.throws(() => parseSnapshot({ ...snapshot, width: -1 }), /格式无效/);
  assert.throws(() => parseSnapshot({ ...snapshot, screenshot: { mimeType: 'image/svg+xml', base64: '<script>' } }), /格式无效/);
  assert.throws(() => parseSnapshot({ ...snapshot, nodes: [snapshot.nodes[0], snapshot.nodes[0]] }), /格式无效/);
  assert.throws(() => parseDevices({ devices: [{ id: '--shell' }] }), /设备列表无效/);
});
test('keeps backend YAML literal and prevents application-header injection', () => {
  const yaml = '- inputText: "熊猫 \\\"测试\\\""';
  assert.equal(composeFlow('org.example.test', [yaml]), `appId: "org.example.test"\n---\n${yaml}\n`);
  assert.throws(() => composeFlow('app\n---\n- back', []), /无效/);
});

test('selector preview counts qualified IDs and hint matches without offering ambiguous selectors for copying', () => {
  const target = { ...snapshot.nodes[0], resourceId: 'entry.button', text: '打开', hintText: '唯一提示' };
  const duplicate = { ...target, nodeId: '1', resourceId: 'sample:id/entry.button', text: '', hintText: '打开' };
  const [id, text, hint] = previewSelectors([target, duplicate], target);
  assert.equal(id.yaml, 'id: "entry\\\\.button"');
  assert.deepEqual(id.matches, ['0', '1']);
  assert.equal(id.unique, false);
  assert.deepEqual(text.matches, ['0', '1']);
  assert.equal(text.unique, false);
  assert.equal(hint.count, 1);
  assert.equal(hint.unique, true);
});

test('preview and replay count accessibility labels and validation errors once per node', () => {
  const target = { ...snapshot.nodes[0], resourceId: '', text: 'Confirm', hintText: '' };
  const other = { ...target, nodeId: '1', text: '', accessibilityText: 'CONFIRM', error: 'Confirm' };
  const invalid = { ...target, nodeId: '2', text: '', error: 'confirm' };
  const nodes = parseSnapshot({ ...snapshot, nodes: [target, other, invalid] }).nodes;
  const [match] = previewSelectors(nodes, target);
  assert.equal(match.unique, false);
  assert.deepEqual(match.matches, ['0', '1', '2']);
  for (const bad of [{ accessibilityText: 42 }, { error: 'bad\0value' }]) {
    assert.throws(() => parseSnapshot({ ...snapshot, nodes: [{ ...target, ...bad }] }), /格式无效/);
  }
});

test('preview includes case variants and text equal to the escaped Maestro expression', () => {
  const node = snapshot.nodes[0];
  const target = { ...node, resourceId: 'entry.Button', text: 'a.b', hintText: '100%' };
  const escaped = { ...node, nodeId: '1', resourceId: 'sample:id/entry.button', text: 'a\\.b', hintText: '' };
  const caseVariant = { ...node, nodeId: '2', resourceId: '', text: '', hintText: 'A.B' };
  const other = { ...node, nodeId: '3', resourceId: '', text: 'axb', hintText: '' };
  const [id, text, percent] = previewSelectors([target, escaped, caseVariant, other], target);
  assert.deepEqual(id.matches, ['0', '1']);
  assert.deepEqual(text.matches, ['0', '1', '2']);
  assert.equal(text.unique, false);
  assert.equal(percent.unique, true);
});

test('preview does not fold the Turkish İ/ı/i variants into one pattern', () => {
  const node = snapshot.nodes[0];
  const target = { ...node, resourceId: '', text: 'İleri', hintText: '' };
  const dotted = { ...node, nodeId: '1', resourceId: '', text: 'ıleri', hintText: '' };
  const plain = { ...node, nodeId: '2', resourceId: '', text: 'ileri', hintText: '' };
  const [text] = previewSelectors([target, dotted, plain], target);
  assert.equal(text.count, 1);
  assert.equal(text.unique, true);
  assert.deepEqual(text.matches, ['0']);
});
