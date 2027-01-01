import assert from 'node:assert/strict';
import test from 'node:test';
import { coordinateTaps, importTouchRecording } from '../src/touch-import';
import { previewSelectors, readSelectorPreview, runtimeId, selectionNote } from '../src/selector-preview';
import { Snapshot, UiNode, validateAction } from '../src/protocol';

const appId = 'org.example.controls';
const attrs = { type: 'Button', hierarchy: 'ROOT,0', bounds: '[5,10][90,70]', enabled: 'true', visible: 'true' };
const point = { W1_Type: attrs.type, W1_HIER: attrs.hierarchy, W1_BOUNDS: attrs.bounds, X_POSI: 30, Y_POSI: 40 };
const dynamicId = 'Button(6)@0x00abc001';
const node: UiNode = { nodeId: '0.0', parentId: '0', text: '保存', hintText: '', resourceId: dynamicId, className: 'Button',
  bounds: { left: 5, top: 10, right: 90, bottom: 70 }, enabled: true, clickable: true };
const snapshot: Snapshot = { snapshotId: 's', width: 100, height: 100, nodes: [node],
  screenshot: { mimeType: 'image/png', base64: '' }, selectorPreviewVersion: 1 };
const capture = (fields: object, finger = {}, sibling?: object, extended = false, root = {}) => {
  const input = JSON.stringify({ EVENT_TYPE: 'pointer', BUNDLE: appId, OP_TYPE: 'click', fingerNumber: 1,
    fingerList: [{ ...point, ...finger }] });
  const children = [{ attributes: { ...attrs, ...fields } }];
  if (sibling) children.push({ attributes: { ...attrs, bounds: '[5,71][90,95]', hierarchy: 'ROOT,1', ...sibling } });
  return importTouchRecording(appId, input, {initial: { attributes: root, children }, after: {}}, extended).yaml;
};

test('scoped choices require explicit support and a stable ancestor in this snapshot', () => {
  const container = { ...node, nodeId: '0', parentId: null, resourceId: 'order.B', inApp: true };
  const button = { ...node, inApp: true };
  const screen: Snapshot = { ...snapshot, nodes: [container, button], scopedSelectorVersion: 1 };
  const plain = { source: 'text', yaml: 'text: "\\\\Q保存\\\\E"', unique: false, count: 2, matches: ['0.0'] };
  const scope = { source: 'text', parentNodeId: '0' };
  const response = { snapshotId: 's', nodeId: '0.0', accessibility: false, candidates: [plain], scoped: [scope] };
  const choices = readSelectorPreview(response, screen, button);
  assert.deepEqual(choices[1], { ...plain, unique: true, count: 1, parentNodeId: '0',
    yaml: plain.yaml + '\nchildOf:\n  id: "\\\\Qorder.B\\\\E"' });
  assert.equal(choices[0].unique, false);
  assert.match(selectionNote(button, choices), /childOf/);
  assert.deepEqual(readSelectorPreview(response, snapshot, button), [plain]);
  const action = { type: 'tapOn', snapshotId: 's', nodeId: '0.0', selectorSource: 'text', parentNodeId: '0' };
  assert.deepEqual(validateAction(action, screen), action);
  assert.throws(() => validateAction(action, snapshot));
  for (const patch of [{ nodeId:'other' }, { inApp:false }, { resourceId:'id.1700000000000' }, { resourceId:'2' },
    { resourceId:'id\n- back' }, { className:'Web' }]) {
    const changed = { ...screen, nodes: [{ ...container, ...patch }, button] };
    assert.throws(() => readSelectorPreview(response, changed, button));
    assert.throws(() => validateAction(action, changed));
  }
  for (const scoped of [[{ ...scope, yaml:'back' }], [scope, scope], [{ ...scope, source:'hintText' }], undefined]) {
    assert.throws(() => readSelectorPreview({ ...response, scoped }, screen, button));
  }
  assert.throws(() => readSelectorPreview({ ...response,
    candidates: [{ ...plain, unique:true, count:1 }] }, screen, button));
});

test('runtime IDs cannot take precedence over stable text or be silently reused as an ancestor', () => {
  for (const id of [dynamicId, 'RCTView(8)@aabbccff', 'Text(345)@0xAB123456']) {
    assert.equal(runtimeId(id), true);
    const yaml = capture({ id, text: '保存' }, { W1_ID: id });
    assert.match(yaml, /text: "保存"/);
    assert.ok(!yaml.includes(id));
    assert.match(capture({ id }, { W1_ID: id }), /point:/);
    assert.match(capture({ id, text: '保存' }, { W1_ID: id + 'a' }), /point:/);
    assert.match(capture({ id, text: '保存' }, {}, { text: '保存' }), /point:/);
    assert.match(capture({}, {}, undefined, false, { id, bounds: attrs.bounds }), /point:/);
  }
  for (const id of ['123', 'submit(123)', 'user@12345678', 'View(42)@support', 'hand(6)@word123', 'user:field/id']) {
    assert.equal(runtimeId(id), false);
    assert.match(capture({ id, text: '保存' }, { W1_ID: id }), /id: /);
  }
  const choices = previewSelectors([node], node);
  assert.equal(choices[0].yaml, 'text: "保存"');
  assert.match(selectionNote(node, choices), /运行时地址/);
});

test('enrich only a bound and eligible pre-action node, count all matching fields', () => {
  assert.match(capture({key: 'entry'}), /id: "entry"/);
  assert.match(capture({hint: '请输入'}), /text: "请输入"/);
  assert.match(capture({hint: '请输入'}, {}, {accessibilityText: '请输入'}), /point:/);
  assert.match(capture({hint: '请输入'}, {}, {error: '请输入'}), /point:/);
  assert.match(capture({accessibilityText: '保存'}), /point:/);
  assert.match(capture({accessibilityText: '保存'}, {}, undefined, true), /text: "保存"/);
  for (const data of [{description:'保存'}, {accessibilityId:'999'}, {originalText:'保存'}, {text:'${variable}'},
    {text:'保存',visible:'false'}, {text:'保存',enabled:false}, {text:'保存',bundleName:'org.other'}]) {
    assert.match(capture(data), /point:/);
  }
  assert.match(capture({text:'保存'}, {W1_Type:'Image'}), /point:/);
  assert.match(capture({key:'field'}, {W1_Type:''}), /point:/);
  assert.match(capture({id:'field'}, {W1_Type:'Button', W1_Text:'other'}), /point:/);
  assert.match(capture({id:'field'}, {}, undefined, false, {bundleName:'com.other'}), /point:/);
  assert.match(capture({id:'field', hostWindowId: 3}, {}, undefined, false, {hostWindowId:'2'}), /point:/);
  assert.match(capture({id:'field', hostWindowId: 3}, {}, undefined, false, {hostWindowId:'3'}), /id: "field"/);
});

test('coordinate review counts recorded taps, not swipes or selector comments', () => {
  const flow = capture({id:dynamicId}) + '\n' + capture({text:'点我',enabled:false});
  assert.equal(coordinateTaps(flow), 2);
  assert.equal(coordinateTaps('# point: "1,2"\n- swipe:\n    start: "1,2"\n    end: "5,9"'), 0);
  assert.equal(coordinateTaps(capture({id:'field'})), 0);
});

test('preview reply is bound to the exact editor snapshot, literal, source and target', () => {
  const candidate = { source:'text', yaml:'text: "\\\\Q保存\\\\E"', unique:true, count:1, matches:['0.0'] };
  const reply = { snapshotId:'s', nodeId:'0.0', accessibility:false, candidates:[candidate] };
  assert.deepEqual(readSelectorPreview(reply, snapshot, node), [candidate]);
  assert.deepEqual(readSelectorPreview({...reply, candidates:[{...candidate, count:2, unique:false}]}, snapshot, node)[0].unique,false);
  for(const change of [{source:'error'}, {source:'hintText'}, {yaml:'text: "other"'}, {yaml:'id: "保存"'},
    {yaml:candidate.yaml+'\n- back'}, {matches:['0.3']}, {count:2}, {matches:[]}, {count:-1}]) {
    assert.throws(()=>readSelectorPreview({...reply, candidates:[{...candidate, ...change}]}, snapshot, node));
  }
  assert.throws(()=>readSelectorPreview({...reply, snapshotId:'t'}, snapshot, node));
  assert.throws(()=>readSelectorPreview({...reply, candidates:[candidate,candidate]}, snapshot, node));
  const label = { ...node, text:'', accessibilityText:'保存' };
  const text = { ...reply, candidates:[{...candidate, source:'accessibilityText'}] };
  assert.throws(()=>readSelectorPreview(text, snapshot, label));
  assert.equal(readSelectorPreview({...text,accessibility:true},snapshot,label)[0].source,'accessibilityText');
  const escaped = { ...node, text:'a\\Eb' };
  const yaml = 'text: '+JSON.stringify('\\Qa\\E\\\\E\\Qb\\E');
  assert.equal(readSelectorPreview({...reply,candidates:[{...candidate,yaml}]},snapshot,escaped)[0].yaml,yaml);
  const action = { type:'tapOn', snapshotId:'s', nodeId:'0.0', selectorSource:'text' };
  assert.deepEqual(validateAction(action,snapshot),action);
  assert.throws(()=>validateAction(action,{...snapshot,selectorPreviewVersion:undefined}));
  assert.throws(()=>validateAction({...action,selectorSource:'error'},snapshot));
});
