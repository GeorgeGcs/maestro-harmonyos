import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inspectLayout } from '../../examples/frameworks/inspect.mjs';

const base = new URL('../../examples/frameworks/', import.meta.url);
const get = file => readFile(new URL(file,base),'utf8');
const script = fileURLToPath(new URL('inspect.mjs', base));
const bundle = 'example.app';
const node = (attributes, children = []) => ({attributes, children});
const screen = (...children) => node({bundleName:bundle}, children);
const command = (...args) => promisify(execFile)(process.execPath, [script, '--sample', 'uni-app-x', '--bundle', bundle, ...args]);

test('count id and key once per node and distinguish missing, empty and populated fields', () => {
  const initial = screen(node({ id:'testButton', key:'testButton', text:'提交', enabled:false }),
    node({ key:'testButton', text:'提交', enabled:'true' }));
  const plain = inspectLayout(initial, bundle, 'uni-app-x');
  assert.deepEqual(plain.ids.testButton, {id:1, key:2, nodes:2, disabled:1});
  assert.equal(plain.labels['提交'].text, 2);
  assert.deepEqual(plain.fields.accessibilityText, {present:0, populated:0});
  const second = screen(node({accessibilityText:''}), node({accessibilityText:'增加一次'}));
  const report = inspectLayout(second, bundle, 'flutter');
  assert.deepEqual(report.fields.accessibilityText, {present:2, populated:1});
  assert.equal(report.labels['增加一次'].accessibilityText, 1);
  assert.equal(report.labels['增加一次'].text, 0);
});

test('uni-app x probe distinguishes the input hint, source ID and saved value without exporting input', () => {
  const app = screen(node({ key: 'reference', hint: '填写备注', text: 'private sample' }),
    node({ text: '已保存 Maestro22' }));
  const record = inspectLayout(app, bundle, 'uni-app-x');
  assert.equal(record.ids.reference.nodes, 1);
  assert.equal(record.labels['填写备注'].hint, 1);
  assert.equal(record.labels['已保存 Maestro22'].text, 1);
  assert.doesNotMatch(JSON.stringify(record), /private sample/);
  assert.equal(inspectLayout(app, bundle, 'uni-app').ids.reference, undefined);
});

test('exclude a foreign window, nested foreign owner and unrelated page content', () => {
  const foreign = node({bundleName:'other.app'}, [node({id:'counter.add', text:'增加一次'})]);
  const app = screen(node({key:'counter.add', text:'增加一次'}), foreign, node({id:'View(3)@0x12345678', text:'not-exported'}));
  const record = inspectLayout([foreign, app], bundle, 'rnoh');
  assert.equal(record.labels['增加一次'].text, 1);
  assert.equal(record.ids['counter.add'].nodes, 1);
  assert.doesNotMatch(JSON.stringify(record), /example\.app|other\.app|12345678|not-exported/);
  for (const input of [foreign, null, {}, node({}), screen({attributes:1}), {attributes:{},children:1}]) {
    assert.throws(() => inspectLayout(input, bundle, 'reference'));
  }
  assert.throws(() => inspectLayout(app, bundle, '__proto__'));
});

test('before and after reports stay independent and a bad second file never prints partial results', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'maestro-layout-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const before = join(dir,'before.json'), after = join(dir,'after.json');
  await writeFile(before, JSON.stringify(screen(node({id:'testButton',enabled:'false'}))));
  await writeFile(after, JSON.stringify(screen(node({id:'testButton',enabled:'true'}))));
  const read = () => command('--layout',before,'--after',after);
  const report = JSON.parse((await read()).stdout);
  assert.equal(report.before.ids.testButton.disabled,1);
  assert.equal(report.after.ids.testButton.disabled,0);
  for (const bad of ['{"raw":"private', Buffer.alloc(8*1024*1024+1), Buffer.from([0xff])]) {
    await writeFile(after, bad);
    await assert.rejects(read(), e => !e.stdout && !e.stderr.includes(dir) && !e.stderr.includes('private'));
  }
});

test('sample sources retain their comparison groups and Flows remain bound to a supplied bundle', async () => {
  const flutter = await get('flutter/lib/main.dart');
  assert.match(flutter,/ValueKey\('counter.keyOnly'\)/);
  assert.match(flutter,/identifier: 'counter\.add'/);
  const rn = await get('rnoh/App.tsx');
  assert.match(rn,/testID="counter.add" nativeID="counter.nativeFallback"/);
  assert.match(rn,/testID=\{'row\.' \+ key\}/);
  for (const file of ['uni-app/pages/index/index.vue','uni-app-x/pages/index/index.uvue']) {
    const template = await get(file);
    assert.match(template,/id="testButton" :disabled="!ready"/);
    assert.match(template,/id="loadingExample" :loading="true" :disabled="true"/);
  }
  for (const file of ['flows/counter-text','flows/counter-id','flows/button-state','flows/list-rebuild','uni-app-x/input','uni-app-x/change-text','uni-app-x/state-text',
    'uni-app/flows/details','reference/canvas','reference/route','reference/theme','web/bound-document','web/bound-language']) {
    const flow = await get(file+'.yaml');
    assert.match(flow,/^appId: \$\{BUNDLE_ID\}/);
    assert.equal(flow.match(/- tapOn:/g)?.length, flow.match(/retryTapIfNoChange: false/g)?.length);
    assert.doesNotMatch(flow, /point:|clearState|replace:|sleep:/);
    if (file.startsWith('web/')) assert.doesNotMatch(flow, /launchApp/);
  }
});

test('custom rendering keeps the visible glyphs separate from exposed fields', () => {
  for (const sample of ['kuikly', 'taro']) {
    const missing = inspectLayout(screen(node({type:'Custom'})), bundle, sample);
    assert.equal(missing.ids['counter.add'].nodes, 0);
    assert.equal(missing.labels['增加一次'].text, 0);
    const exposed = inspectLayout(screen(node({key:'counter.add'}, [node({text:'增加一次'})])), bundle, sample);
    assert.equal(exposed.ids['counter.add'].nodes, 1);
    assert.equal(exposed.labels['增加一次'].text, 1);
  }
  const canvas = inspectLayout(screen(node({type:'Canvas'}),
    node({type:'Canvas',id:'canvas.add',accessibilityText:'自绘增加一次'})), bundle, 'canvas');
  assert.equal(canvas.labels['仅绘制的按钮'].text, 0);
  assert.equal(canvas.labels['自绘增加一次'].accessibilityText, 1);
  assert.equal(canvas.ids['canvas.add'].nodes, 1);
  const detail = inspectLayout(screen(node({text:'当前编号 Sample42'}),node({text:'hidden-123'})), bundle, 'uni-app');
  assert.equal(detail.labels['当前编号 Sample42'].text, 1);
  assert.equal(detail.ids['detail.echo'].nodes, 0);
  assert.doesNotMatch(JSON.stringify(detail),/hidden-123/);
});

test('framework probes retain distinct business state and visible-only fallbacks', async () => {
  const tagged = await get('kuikly/TaggedCounterPage.kt');
  assert.match(tagged, /viewName\(\) = "CounterLabel"/);
  assert.match(await get('kuikly/CounterDelegate.ets'), /views\.set\('CounterLabel'/);
  assert.match(await get('kuikly/CounterPage.kt'), /testTag\("counter\.add"\)/);
  const details = await get('uni-app/flows/details.yaml');
  assert.match(details, /inputText: Sample42\n- hideKeyboard\n- assertVisible: 当前编号 Sample42/);
  assert.match(details, /回到计数器[\s\S]*assertVisible: 计数 1/);
  assert.doesNotMatch(details, /\bid:|\bcss:/);
  const appRoute = await get('reference/route.yaml');
  assert.doesNotMatch(appRoute, /setLocation|travel/);
  assert.match(appRoute, /222 米[\s\S]*111 米[\s\S]* 0 米[\s\S]*enabled: false[\s\S]*enabled: true/);
  assert.doesNotMatch(await get('reference/LocationProbe.ets'), /geoLocationManager|@kit\.LocationKit/);
});

test('uni-app x uses the actual label or input hint when the runtime only exposes numeric keys', async () => {
  const report = inspectLayout(screen(
    node({ type: 'CustomFrameNode', enabled: 'true' }, [node({ text: '切换可用性' })]),
    node({ type: 'TextInput', id: '28', key: '28', hint: '填写备注' }),
    node({ text: '已保存 无' }),
  ), bundle, 'uni-app-x');
  assert.equal(report.ids.reference.nodes, 0);
  assert.equal(report.ids['counter.toggle'].nodes, 0);
  assert.equal(report.labels['填写备注'].hint, 1);
  assert.equal(report.labels['填写备注'].text, 0);
  const note = await get('uni-app-x/input.yaml');
  assert.match(note, /text: "填写备注"[\s\S]+inputText: "Maestro22"[\s\S]+assertVisible: "已保存 Maestro22"/);
  const title = await get('uni-app-x/change-text.yaml');
  assert.match(title, /text: "切换文案"[\s\S]+text: "Add once"[\s\S]+assertVisible: "计数 2"/);
  const state = await get('uni-app-x/state-text.yaml');
  assert.match(state, /text: "提交"[\s\S]+assertVisible: "计数 0"[\s\S]+text: "提交"[\s\S]+assertVisible: "计数 1"/);
  for (const flow of [note, title, state]) assert.doesNotMatch(flow, /^\s*(?:id|enabled):/m);
});

test('uni H5 counter labels belong to a nested element, click targets stay on the buttons', async () => {
  const host = await get('web/Index.ets');
  assert.match(host, /\.id\('probe-uni'\)/);
  assert.match(host, /debugEnabled: boolean = false/);
  const first = await get('web/bound-document.yaml');
  const second = await get('web/bound-language.yaml');
  assert.equal(first.split('[id="counter.value"] > *').length - 1, 2);
  assert.match(second, /\[id="counter\.value"\] > \*[\s\S]+计数 2/);
  for (const flow of [first, second]) {
    for (const section of flow.split('- tapOn:').slice(1)) {
      assert.match(section, /^\s*css: '\[id="counter\.(add|language)"\]'\s+text:/);
    }
  }
});
