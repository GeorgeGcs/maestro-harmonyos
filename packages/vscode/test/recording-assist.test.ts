import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSnapshot, Snapshot, Transport, UiNode } from '../src/protocol';
import { groupRepeatedSteps, pageChange, recordingPage } from '../src/recording-assist';
import { preferredChoice, PreviewChoice } from '../src/selector-preview';
import { OperationStopped, RecorderSession } from '../src/session';
import { snapshot } from './snapshot';

const node = (id: string, props: Partial<UiNode> = {}): UiNode => ({
  ...snapshot.nodes[0], nodeId: id, text: '', className: 'Button', resourceId: id, inApp: true, ...props,
});
const frame = (id: string, ...nodes: UiNode[]): Snapshot => ({
  ...snapshot, snapshotId: id, nodes, selectorPreviewVersion: 1,
});
const home = frame('home', node('catalog'), node('open'), node('nav'));
const detail = frame('detail', node('save'), node('detail.title'), node('nav'));
const tap = { type: 'tapOn', nodeId: 'open', snapshotId: 'home' };
const command = '- tapOn:\n    id: "open"\n    retryTapIfNoChange: false';
const connection = { appId: 'demo.app', deviceId: 'sim', artifactsDir: 'out' };

test('one marker per control, not per label, and only the current app can suggest a transition', () => {
  const before = recordingPage(home.nodes);
  const changed = pageChange(before, recordingPage(detail.nodes));
  assert.equal(changed?.candidates[0].value, 'detail.title');
  assert.match(changed!.reason, /新增 2 .*消失 2/);
  assert.throws(() => parseSnapshot(frame('bad', node('save', { inApp: 'false' as any }))));
  for (const nodes of [
    [node('nav'), node('catalog'), node('shared', { text: '出现' })],
    [...home.nodes, ...detail.nodes],
    [node('a', {inApp: false}), node('b', {inApp: true})],
    [node('a', {inApp: undefined}), node('b', {inApp: undefined})],
    [node('a', { className: 'TextInput' }), node('b', { className: 'TextArea' })],
    [node('password'), node('otpBox'), node('tokenLabel')],
    [node('a', { resourceId: '', text: '本人@example.org' }), node('b', { resourceId: '', text: '10:40' })],
    [node('ok'), node('OK'), node('back'), node('BACK')],
  ]) assert.equal(pageChange(before, recordingPage(nodes)), undefined);
  const dialog = pageChange(before, recordingPage([...home.nodes, node('question', { className:'AlertDialog' }), node('cancel')]));
  assert.match(dialog!.reason, /弹窗/);
  const text = pageChange(before, recordingPage([node('0', { text: '订单详情' }), node('1', { text: '完成' })]));
  assert.equal(text?.candidates[0].source, 'text');
});

test('shared tab bars do not mask navigation from nine rows to two, but two updated rows alone are not a page', () => {
  const persistent = ['list_001', 'secondLevelMenu00', 'tabBar0', 'tabBar1', 'tabBar2', 'tabBar3',
    '组件', '通用', '动画', '全局方法'].map(id => node(id));
  const rows = (labels: string[]) => labels.map(text => node(text, {resourceId:'', text}));
  const content = rows(['空白与分隔','按钮与选择','滚动与滑动','信息展示与动效','文本与输入','辅助','画布','行列与分栏','栅格']);
  const short = rows(['弹窗', 'BindContextMenu 菜单']);
  const home = recordingPage([...persistent, ...content]);
  const next = recordingPage([...persistent, ...short]);
  const forward = pageChange(home, next);
  assert.equal(forward?.candidates[0].value, '弹窗');
  assert.equal(forward?.candidates[0].source, 'text');
  assert.equal(pageChange(next, home)?.candidates.length, 9);
  assert.equal(pageChange(home, recordingPage([...persistent, ...content.slice(0,7), ...short])), undefined);
});

test('a unique stable label outranks a UUID, without deleting manual alternatives or picking duplicates', () => {
  const items = ['resource-id','text','hintText'].map(source => ({
    source, count: 1, yaml: source, unique: true, matches: ['a'],
  })) as PreviewChoice[];
  const target = node('a', { resourceId: 'post-11ff11aa-02af-4bf7-bead-123456abcdef', text: '确定' });
  assert.equal(preferredChoice(target, items), items[1]);
  assert.equal(preferredChoice({ ...target, className: 'TextInput', hintText: '请输入' }, items), items[2]);
  assert.equal(preferredChoice(node('stable'), items), items[0]);
  assert.equal(preferredChoice(target, items.map(x => ({...x, unique:false}))), undefined);
});

class Recorder implements Transport {
  frames = [home, detail, frame('asserted', ...detail.nodes)];
  actions: object[] = [];
  calls: string[] = [];
  ambiguous = false;
  stale = false;
  preview?: () => Promise<unknown>;
  async request(name: string, params: any): Promise<unknown> {
    this.calls.push(name);
    if (name === 'connect') return connection;
    if (name === 'snapshot') return this.frames.shift();
    if (name === 'action') {
      this.actions.push(params);
      if (params.type === 'assertVisible' && this.stale) throw new Error('STALE_SNAPSHOT');
      return { yaml: params.type === 'assertVisible' ? '- assertVisible:\n    id: ' + JSON.stringify('\\Qdetail.title\\E') : command };
    }
    if (name === 'previewSelector') {
      if (this.preview) return this.preview();
      const { snapshotId, nodeId } = params;
      return { snapshotId, nodeId, accessibility: false, candidates: [{ source: 'resource-id',
        yaml: 'id: ' + JSON.stringify('\\Q' + nodeId + '\\E'), count: this.ambiguous ? 2 : 1,
        unique: !this.ambiguous, matches: [nodeId] }] };
    }
    if (name === 'watchSelector') {
      if (params.clear) return { snapshotId: params.snapshotId, cleared: true };
      return { snapshotId: params.snapshotId, status: 'UNIQUE', count: 1, source: params.selectorSource,
        labelChanged: false, moved: false };
    }
    if (name === 'disconnect') return {disconnected:true};
    throw Error('unsupported request');
  }
  async dispose(): Promise<void> {}
}
async function setup() {
  const session = new RecorderSession(() => {});
  const recorder = new Recorder();
  await session.connect(recorder, connection);
  return {session, recorder};
}

test('suggestions consult the existing frame, then require an explicit successful assertion', async () => {
  const {session, recorder} = await setup();
  await session.action(tap);
  assert.deepEqual(recorder.calls, ['connect','snapshot','action','snapshot','previewSelector']);
  assert.deepEqual(session.state.steps, [command]);
  const hint = session.state.suggestion!;
  assert.match(hint.yaml, /assertVisible/);
  assert.doesNotMatch(session.yaml(), /assertVisible/);
  await session.respondToHint('other', true);
  assert.equal(recorder.actions.length, 1);
  await session.respondToHint('detail', true);
  await session.respondToHint('detail', true);
  assert.equal(session.state.suggestion, undefined);
  assert.deepEqual(recorder.actions[1], { type: 'assertVisible', snapshotId: 'detail', nodeId: 'detail.title', selectorSource:'resource-id' });
  assert.equal(recorder.actions.length, 2);
  assert.deepEqual(session.state.steps, [command, hint.yaml]);
});

test('reject hidden duplicates, missing ownership, old bridges and failed previews without losing the tap', async () => {
  for (const mode of ['ambiguous', 'old', 'noOwner', 'error', 'wrongFrame']) {
    const {session, recorder} = await setup();
    if (mode === 'ambiguous') recorder.ambiguous = true;
    if (mode === 'old') recorder.frames[0] = {...detail, selectorPreviewVersion:undefined};
    if (mode === 'noOwner') recorder.frames[0] = frame('legacy', ...detail.nodes.map(n => ({...n, inApp: undefined})));
    if (mode === 'error') recorder.preview = async () => { throw Error('unavailable'); };
    if (mode === 'wrongFrame') recorder.preview = async () => ({snapshotId:'wrong'});
    await session.action(tap);
    assert.equal(session.state.suggestion, undefined);
    assert.equal(recorder.actions.length, 1);
    assert.deepEqual(session.state.steps, [command]);
    assert.equal(recorder.calls.filter(c => c === 'previewSelector').length,
      mode === 'ambiguous' ? 2 : ['old', 'noOwner'].includes(mode) ? 0 : 1);
  }
});

test('refresh, dismiss, clear or disconnect invalidate a prior proposal', async () => {
  for (const op of ['refresh','dismiss','clear','disconnect']) {
    const {session, recorder} = await setup();
    await session.action(tap);
    if (op === 'refresh') await session.refresh();
    if (op === 'dismiss') await session.respondToHint('detail', false);
    if (op === 'clear') session.clear();
    if (op === 'disconnect') await session.disconnect();
    await session.respondToHint('detail', true);
    assert.equal(recorder.actions.length, 1);
    assert.equal(session.state.suggestion, undefined);
  }
});

test('a page change during acceptance keeps the original command only', async () => {
  const {session, recorder} = await setup();
  await session.action(tap);
  recorder.stale = true;
  await assert.rejects(session.respondToHint('detail', true), /STALE/);
  assert.deepEqual(session.state.steps, [command]);
  assert.equal(session.state.suggestion, undefined);
  assert.equal(session.state.snapshot, null);
});

test('stop during a preview never resurrects an assertion after device release', async () => {
  const {session, recorder} = await setup();
  let resume!: () => void, started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  recorder.preview = () => new Promise<void>(resolve => { resume = resolve; started(); });
  const action = session.action(tap);
  await ready;
  await session.stop();
  resume();
  await assert.rejects(action, OperationStopped);
  assert.equal(session.state.suggestion, undefined);
  assert.equal(session.state.connected, false);
  assert.deepEqual(session.state.steps, [command]);
});

test('repeat is optional and preserves iteration count and the original step history at replay', async () => {
  const {session, recorder} = await setup();
  recorder.frames = [frame('t2', ...home.nodes), frame('t3', ...home.nodes), frame('t4', ...home.nodes)];
  for (const snapshotId of ['home','t2','t3']) await session.action({...tap, snapshotId});
  const raw = session.yaml();
  assert.equal(raw.match(/tapOn:/g)?.length, 3);
  session.setGrouping(true);
  const grouped = session.yaml();
  assert.ok(grouped.includes('- repeat:\n    times: 3\n    commands:\n      - tapOn:\n          id: "open"'));
  assert.deepEqual(session.state.steps, [command,command,command]);
  session.setGrouping(false);
  assert.equal(session.yaml(), raw);
  session.setGrouping(true);
  await session.replay(async (_connection, input) => {
    assert.equal(input, grouped);
    return { exitCode: 0, artifactsDir: 'out' };
  });
  assert.equal(recorder.actions.length, 3);
});

test('grouping stops at gaps and does not absorb annotations, coordinates, input or assertion commands', () => {
  const swipe = '- swipe:\n    direction: UP\n    duration: 600';
  const steps = [command, command, swipe, swipe];
  assert.equal(groupRepeatedSteps(steps).length, 2);
  assert.deepEqual(groupRepeatedSteps(steps, new Set([1,3])), steps);
  for (const step of ['# annotation\n' + command, '- assertVisible: Home', '- inputText: "abc"', '- launchApp',
    '- back', '- takeScreenshot: A', command + '\n# check label', '- tapOn:\n    point: "5,6"', '- tapOn:\n    id: "${X}"']) {
    assert.deepEqual(groupRepeatedSteps([step, step]), [step, step]);
  }
});

test('a swipe or keyboard change is not a new page and does not invoke preview', async () => {
  for (const action of [{type:'swipe',direction:'DOWN',duration:600}, {type:'inputText',text:'draft'}]) {
    const {session, recorder} = await setup();
    await session.action(action);
    assert.equal(recorder.calls.includes('previewSelector'), false);
    assert.equal(session.state.suggestion, undefined);
  }
});

test('locator comparison is local to one editor connection, never a recording step or coordinate input', async () => {
  const transport = new Recorder();
  const session = new RecorderSession(() => {});
  const moved: Snapshot = { ...detail, selectorWatchVersion: 1,
    selectorHealth: { snapshotId: detail.snapshotId, source: 'resource-id', status: 'AMBIGUOUS',
      count: 2, moved: false, labelChanged: false } };
  transport.frames = [{ ...home, selectorWatchVersion: 1 }, moved];
  await session.connect(transport, connection);
  await session.watchSelector('home', 'open', 'resource-id', false);
  assert.deepEqual(transport.calls, ['connect', 'snapshot', 'watchSelector']);
  assert.equal(session.state.snapshot?.selectorHealth?.count, 1);
  await session.refresh();
  assert.equal(session.state.snapshot?.selectorHealth?.count, 2);
  await assert.rejects(session.watchSelector('home', 'open', 'text', false), /刷新/);
  await assert.rejects(session.watchSelector('detail', 'open', 'text', false), /当前应用/);
  await session.watchSelector('detail', undefined, undefined, true);
  assert.equal(session.state.snapshot?.selectorHealth, undefined);
  assert.deepEqual(transport.calls, ['connect', 'snapshot', 'watchSelector', 'snapshot', 'watchSelector']);
  assert.deepEqual(session.state.steps, []);
  assert.deepEqual(transport.actions, []);
  assert.throws(() => parseSnapshot({ ...moved, selectorWatchVersion: undefined }));
  for (const bad of [{ count: 1 }, { count: -1 }, { status: 'UNIQUE' }, { snapshotId: 'other' }, { source: 'css' }]) {
    assert.throws(() => parseSnapshot({ ...moved, selectorHealth: { ...moved.selectorHealth, ...bad } }));
  }
  const legacy = new RecorderSession(() => {});
  await legacy.connect(new Recorder(), connection);
  await assert.rejects(legacy.watchSelector('home', 'open', 'text', false), /刷新/);
});
