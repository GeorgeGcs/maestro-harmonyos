import test from 'node:test';
import assert from 'node:assert/strict';
import { importTouchRecording, coordinateTaps } from '../src/touch-import';

const app = 'org.demo.app';
const file = (n: number) => `layout_1787807825593000_${n}.json`;
const button = (id: string, text: string, i: number, extra = {}) => ({
  attributes: { id, text, type: 'Button', hierarchy: `ROOT,${i}`, bounds: `[0,${i * 80}][80,${(i+1) * 80}]`, ...extra },
});
const scene = (...children: unknown[]) => ({ attributes: {bundleName:app}, children });
const initial = scene(button('action','打开',0), button('action','删除',1), button('item','打开',2));
const detail = scene(button('page.title','详情',0),button('submit','提交',1));
const click = (n: number, bundle = app, payload = {}) => JSON.stringify({
  EVENT_TYPE:'pointer', BUNDLE:bundle, OP_TYPE:'click', fingerNumber:'1',
  FILEPAHT: '/data/local/tmp/' + file(n),
  fingerList:[{ X_POSI:20, Y_POSI:30, W1_Type:'Button', W1_BOUNDS:'[0,0][80,80]', W1_HIER:'ROOT,0', ...payload }],
});
const record = (source: unknown, after?: unknown, bundle = app, fields = {}) =>
  importTouchRecording(app, click(1, bundle, fields), { initial:source, after:{[file(1)]:after} }, false, {assertionHints:true});

test('intersect two individually ambiguous literals only when their unique matching node was the hit', () => {
  const flow = record(initial);
  assert.match(flow.yaml, /id: "action"\n    text: "打开"/);
  assert.equal(coordinateTaps(flow.yaml), 0);
  const ambiguous = scene(...initial.children, button('other/Action','打开',3, {visible:false}));
  assert.equal(coordinateTaps(record(ambiguous).yaml), 1);
  const special = scene(button('action.1','a+b?',0), button('action.1','b',1), button('x','a+b?',2));
  assert.ok(record(special).yaml.includes('id: "action\\\\.1"\n    text: "a\\\\+b\\\\?"'));
  assert.equal(coordinateTaps(record(initial, undefined, app, {W1_ID:'mismatch'}).yaml), 1);
});

test('touch selection prefers stable text over a volatile id, preserves normal ids and avoids typed values', () => {
  assert.match(record(scene(button('post-11ff11aa-02af-4bf7-bead-123456abcdef','保存',0))).yaml, /text: "保存"/);
  assert.match(record(scene(button('save-14','保存',0))).yaml, /id: "save-14"/);
  const input = scene(button('','sensitive',0,{ type:'TextInput', hint:'搜索商品' }));
  const result = record(input, undefined, app, {W1_Type:'TextInput', W1_Text:'sensitive'});
  assert.match(result.yaml, /text: "搜索商品"/);
  assert.doesNotMatch(result.yaml, /sensitive/);
});

test('opt-in touch suggestions are comments backed by both app-owned layouts and a unique escaped ID', () => {
  const flow = record(initial, detail);
  assert.equal(flow.steps,1);
  assert.equal(flow.hints,1);
  assert.ok(flow.yaml.includes('# - assertVisible:\n#     id: "page\\\\.title"'));
  assert.doesNotMatch(flow.yaml, /^[^#]*assertVisible|详情|提交/m);
  const plain = importTouchRecording(app, click(1), {initial, after:{[file(1)]:detail}});
  assert.equal(plain.hints,0);
  assert.ok(flow.yaml.startsWith(plain.yaml));
  const foreign = { ...detail, attributes: {bundleName:'other.app'} };
  const unknown = { ...detail, attributes:{} };
  const hidden = scene(...detail.children, button('page.title','其它',3, {visible:false}), button('submit','x',4, {visible:false}));
  for (const output of [
    record(initial, initial), record(initial, foreign), record(initial, unknown), record(initial, hidden),
    record(initial, detail, ''), record(initial, detail, app, {W1_ID:'absent'}), record(initial),
    record(initial, scene(button('', '欢迎', 0), button('', '按钮', 1))),
  ]) assert.equal(output.hints,0);
});

test('repeated gestures preserve exact counts and cannot cross a skipped event, missing layout or coordinate tap', () => {
  const convert = (...events: string[]) => importTouchRecording(app, events.join('\n'),
    {initial, after:{[file(1)]:initial,[file(2)]:initial}}, false, {groupRepeated:true});
  const grouped = convert(click(1),click(2),click(3));
  assert.equal(grouped.steps,3);
  assert.equal(grouped.skipped,0);
  assert.match(grouped.yaml, /times: 3\n    commands:\n      - tapOn:\n          id: "action"/);
  assert.equal(grouped.yaml.match(/retryTapIfNoChange/g)?.length,1);
  const gap = convert(click(1), click(3));
  assert.doesNotMatch(gap.yaml,/repeat:/);
  assert.equal(coordinateTaps(gap.yaml),1);
  assert.equal(coordinateTaps(convert(click(5), click(6), click(7)).yaml),2);
  const swipe = JSON.stringify({ EVENT_TYPE:'pointer', BUNDLE:app, OP_TYPE:'swipe', duration:400000000,
    fingerNumber:1, fingerList:[{X_POSI:5,Y_POSI:50,X2_POSI:5,Y2_POSI:10}] });
  assert.match(convert(swipe,swipe).yaml, /times: 2/);
  const interrupted = convert(swipe, '{}', swipe);
  assert.equal(interrupted.skipped,1);
  assert.doesNotMatch(interrupted.yaml,/repeat:/);
});
