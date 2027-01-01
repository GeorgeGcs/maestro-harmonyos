import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import { snapshot } from './snapshot';
import { workbenchPage } from '../src/workbench-page';

class Control {
  handlers = new Map<string, () => void>();
  children: Control[] = [];
  disabled = false; hidden = false; checked = false; value = ''; textContent = '';
  dataset = {}; style = {}; classList = { toggle() {} };
  addEventListener(event: string, handler: () => void) { this.handlers.set(event, handler); }
  emit(event = 'click') { this.handlers.get(event)!(); }
  appendChild(item: Control) { this.children.push(item); }
  append(item: Control) { this.appendChild(item); }
  replaceChildren() { this.children = []; }
  querySelectorAll() { return this.children; }
  querySelector() { return null; }
  removeAttribute() {}
  setAttribute() {}
}

test('the recorder webview binds current controls, sends only the proposal id, and keeps manual selector choice', async () => {
  const media = await readFile(path.join(__dirname, '../../media/recorder.js'), 'utf8');
  const template = workbenchPage('vscode','sample', name => name, 'local');
  const controls = new Map([...template.matchAll(/\bid="([\w-]+)"/g)].map(m => [m[1], new Control()]));
  const get = (id: string) => { assert.ok(controls.has(id), 'Missing webview control ' + id); return controls.get(id)!; };
  const sent: any[] = [];
  let dispatch!: (event: { data: any }) => void;
  runInNewContext(media, {
    window: {createWorkbench: () => ({update() {}, selection() {}, message() {}}), addEventListener(_event: string, listener: typeof dispatch) { dispatch = listener; }},
    document: {getElementById: get, createElement: () => new Control()},
    acquireVsCodeApi: () => ({ postMessage(msg: unknown) { sent.push(structuredClone(msg)); } }),
  });
  assert.deepEqual(sent.pop(), {type:'ready'});
  const state = {type:'state', connected:true, stepCount:2, snapshot:{...snapshot,selectorPreviewVersion:1,selectorWatchVersion:1,nodes:snapshot.nodes.map(n => ({ ...n, inApp:true }))},
    suggestion:{snapshotId:'frame-1',reason:'页面变化',yaml:'- assertVisible: 保存'}, groupRepeated:true};
  dispatch({data:{...state,yaml:'retained'}});
  assert.equal(get('hintYaml').textContent, state.suggestion.yaml);
  assert.equal(get('assertionHint').hidden,false);
  assert.ok(get('groupTouch').checked && get('groupRepeated').checked);
  get('acceptHint').emit();
  assert.deepEqual(sent.pop(),{type:'acceptHint',snapshotId:'frame-1'});
  get('dismissHint').emit();
  assert.deepEqual(sent.pop(),{type:'dismissHint',snapshotId:'frame-1'});
  get('groupTouch').checked=false; get('groupTouch').emit('change');
  assert.deepEqual(sent.pop(),{type:'groupRepeated',enabled:false});
  get('touchHints').checked=true; get('touchHints').emit('change');
  assert.deepEqual(sent.pop(),{type:'touchHints',enabled:true});
  get('nodes').children[0].emit();
  const candidates = ['resource-id','text'].map(source => ({ source, unique:true, matches:['0'], count:1, yaml:source }));
  dispatch({data:{type:'selectorPreview', candidates, preferred:'text', snapshotId:'frame-1', nodeId:'0'}});
  get('tap').emit();
  assert.equal(sent.pop().action.selectorSource,'text');
  get('selectorCandidates').children[0].children[0].emit();
  get('tap').emit();
  assert.equal(sent.pop().action.selectorSource,'resource-id');
  get('watchSelector').emit();
  assert.deepEqual(sent.pop(), {type:'watchSelector',snapshotId:'frame-1',nodeId:'0',source:'resource-id'});
  dispatch({data:{type:'selectorPreview', candidates:[{...candidates[0],parentNodeId:'order'}],
    preferred:'resource-id',snapshotId:'frame-1',nodeId:'0'}});
  get('tap').emit();
  assert.equal(sent.pop().action.parentNodeId, 'order');
  get('watchSelector').emit();
  assert.equal(sent.pop().parentNodeId, 'order');
  dispatch({data:{...state, snapshot:{...state.snapshot, selectorHealth: {
    count:2, status:'AMBIGUOUS', source:'resource-id', snapshotId:'frame-1', moved:false, labelChanged:false,
  }}}});
  assert.equal(get('selectorHealth').hidden, false);
  assert.match(get('healthCount').textContent, /控件 ID · 1 → 2/);
  assert.match(get('healthDetail').textContent, /重名/);
  get('stopWatch').emit();
  assert.deepEqual(sent.pop(), {type:'watchSelector',snapshotId:'frame-1',clear:true});
  dispatch({data:{...state,busy:true,suggestion:undefined}});
  assert.equal(get('yaml').value,'retained');
  assert.ok(get('assertionHint').hidden);
  assert.ok(get('acceptHint').disabled && get('groupTouch').disabled);
  assert.equal(get('hintYaml').textContent,'');
  dispatch({data:{...state, snapshot:null, busy:true}});
  assert.equal(get('emptyTitle').textContent, '正在更新设备画面…');
  dispatch({data:{...state, snapshot:null, busy:false}});
  assert.match(get('emptyHint').textContent, /刷新/);
  get('replay').emit();
  assert.deepEqual(sent.pop(),{type:'replay'});
  get('stepTrace').checked = true;
  get('stepTrace').emit('change');
  assert.equal(get('traceWarning').hidden,false);
  get('replay').emit();
  assert.deepEqual(sent.pop(),{type:'replay',stepTrace:true});
  get('refresh').emit();
  assert.deepEqual(sent.pop(),{type:'refresh'});
  get('stepTrace').checked = false;
  get('stepTrace').emit('change');
  assert.equal(get('traceWarning').hidden,true);
  dispatch({data:{...state, connected:false, snapshot:null}});
  assert.equal(get('emptyTitle').textContent, '连接设备后显示画面');
});
