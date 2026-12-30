import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import { activeFrame, codeWindow, panelCommand, reportSteps, selectorChoices, WorkbenchSource, workbenchRun } from '../src/workbench';
import { workbenchPage } from '../src/workbench-page';
import type { InteractiveRun } from '../src/interactive-run';
import { RecorderSession } from '../src/session';
import { replayFileHash } from '../src/replay-evidence';
import { snapshot } from './snapshot';

test('the two pages expose the same controls with unique ids and only load host-specific transports', () => {
  const pages = ['vscode','web'].map(host => workbenchPage(host as 'web'|'vscode','qa', n => n, 'self'));
  const ids = pages.map(html => [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  assert.deepEqual(ids[0],ids[1]);
  assert.equal(ids[0].length,new Set(ids[0]).size);
  assert.ok(['screen','tap','acceptHint','reportSteps','resume','stepIn','next','stepOut','stack','stop'].every(id => ids[0].includes(id)));
  assert.ok(!pages[0].includes('web-transport.js') && pages[1].includes('web-transport.js'));
  for (const html of pages) {
    assert.ok(html.includes("default-src 'none'"));
    assert.ok(!html.includes('unsafe-inline'));
    assert.ok(!html.includes('ComponentCollection'));
    for (const script of html.matchAll(/<script\b[^>]+>/g)) assert.match(script[0],/nonce="qa"/);
  }
});

test('undo edits one action and splits repeat groups without calling the device', () => {
  let changed = 0;
  const session = new RecorderSession(() => ++changed);
  const tap = '- tapOn:\n    id: "menu"';
  Object.assign(session.state,{ appId:'org.example',steps:[tap,tap], suggestion:{}, groupRepeated:true });
  session.state.busy = true;
  assert.throws(() => session.undo(),/等待/);
  session.state.busy = false;
  session.undo();
  assert.equal(session.state.suggestion,undefined);
  assert.equal(session.state.steps.length,1);
  session.state.steps.push(tap);
  assert.ok(!session.yaml().includes('repeat:'));
  assert.equal(changed,1);
});

test('only verified source excerpts are shown and common credential fields are masked without moving the line', () => {
  const source = '\uFEFFappId: test\r\nenv:\r\n  DB_PASSWORD: "dummy"\r\n---\r\n- tapOn: 立即登录\r\n';
  const bytes = Buffer.from(source);
  const hash = replayFileHash(bytes);
  const view = codeWindow(bytes,hash,{offset:source.indexOf('tapOn')})!;
  assert.equal(view.line,5);
  assert.equal(view.lines[0],'appId: test');
  assert.equal(view.lines[2],'  DB_PASSWORD: ••••••');
  assert.equal(codeWindow(bytes,'changed',{line:5}),undefined);
  assert.equal(codeWindow(bytes,hash,{offset:-1}),undefined);
  assert.equal(codeWindow(bytes,hash,{line:25}),undefined);
});

function running(file: string, hash: string) {
  const frame = {command:'TapOnElementCommand',line:3, source:{file, key:file, hash, lines:new Set([3])}};
  return {viewId:'one', active:true, status:'正在执行', previewEnabled:true, frame:'data',
    debug:{paused:{seq:2,reason:'breakpoint',frames:[frame],variables:{ CITY:'Hangzhou' }}},
    request:{input:{flowPath:file},connection:{deviceId:'emulator'}},progress:{steps:[],flows:[]}} as unknown as InteractiveRun;
}

test('stale buttons, out of range frames and untrusted debug requests cannot resume a different pause', () => {
  const run = running('draft.yaml','hash');
  assert.equal(panelCommand(run,run.viewId,2,'stepIn'),'stepIn');
  for (const args of [['old',2,'stepIn'],[run.viewId,1,'next'],[run.viewId,2,'evaluate'],[run.viewId,2,'pause']]) {
    assert.throws(() => panelCommand(run,args[0],args[1],args[2]));
  }
  assert.equal(activeFrame(run,run.viewId,2,0)?.line,3);
  assert.equal(activeFrame(run,run.viewId,2,1),undefined);
  assert.equal(activeFrame(run,run.viewId,1,0),undefined);
  assert.equal(workbenchRun(run,false).frame,undefined);
  assert.equal(workbenchRun(run,true).frame,'data');
});

test('report counts YAML rows in display order, omits setup and retains a failing host step', () => {
  const internal = {id:'host',sequence:1,command:'ApplyConfigurationCommand',state:'通过',depth:0};
  const source = {identity:'main.yaml',snapshot:'sources/test.yaml',sha256:'a'.repeat(64),offset:30};
  const rows = [{...internal,id:'stop',state:'失败',sequence:4},
    {...internal,id:'retry',source,tryNo:2,sequence:3},{...internal,id:'first',source,tryNo:1,sequence:2},internal];
  assert.deepEqual(reportSteps(rows).map(row => row.id),['first','retry','stop']);
  assert.equal(rows[0].id,'stop');
});

test('a late source cannot repaint the new attempt and no source path is sent to the view', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'mh-workbench-'));
  t.after(() => fs.rm(folder,{recursive:true,force:true}));
  const file = path.join(folder,'child.yaml'), bytes = Buffer.from('appId: demo\n---\n- tapOn: 登录');
  await fs.writeFile(file,bytes);
  const run = running(file,replayFileHash(bytes));
  const display = new WorkbenchSource(), messages: object[] = [];
  const post = (m: object) => messages.push(m);
  const pending = display.update(run,post,() => [3]);
  await display.update(undefined,post,() => []);
  await pending;
  assert.equal(messages.length,0);
  await display.update(run,post,() => [3]);
  assert.equal(messages.length,1);
  assert.ok(!JSON.stringify([messages,workbenchRun(run,true)]).includes(path.basename(folder)));
  assert.deepEqual((messages[0] as { locations:number[] }).locations,[3]);
  await fs.writeFile(file,'changed');
  await display.update(run,post,() => [],0,true);
  assert.equal((messages[1] as { code?:object }).code,undefined);
});

test('the host ignores unknown node ids before sending selector requests', async () => {
  const transport = {request: async () => {throw new Error('unexpected call');},dispose:async () => {}};
  assert.equal(await selectorChoices(transport,snapshot,'absent'),undefined);
  assert.equal((await selectorChoices(transport,snapshot,'0'))?.snapshotId,snapshot.snapshotId);
});
