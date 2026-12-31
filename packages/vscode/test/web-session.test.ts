import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, TestContext } from 'node:test';
import { describeCheckResult, WebSession } from '../src/web-session';
import { WorkbenchProject } from '../src/workbench-project';

async function setup(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'maestro-web-session-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const messages: object[] = [], calls: string[] = [];
  const session = new WebSession({
    project:await WorkbenchProject.open(root),
    tools:{cliDirectory:'',javaPath:'',hdcPath:''},watches:[],device:'emu-allowed',
  }, message => messages.push(message), async () => ({
    async request(method: string) {
      calls.push(method);
      assert.equal(method,'deviceStates','no command may be sent to an unavailable or unrelated device');
      return { flowDebugVersion:1, devices:[
        {id:'emu-allowed',status:'busy'}, {id:'unrelated-hardware',status:'available'},
      ]};
    },
    async dispose() { calls.push('dispose'); },
  }));
  return {session,messages,calls,root};
}

test('browser cannot select an unrelated device or take a busy device even with a stale or forged request',async t => {
  const {session,messages,calls,root} = await setup(t);
  await fs.writeFile(path.join(root,'test.yaml'),'appId: test.app\n---\n- back\n');
  await session.receive({type:'ready'});
  assert.match(JSON.stringify(messages),/emu-allowed/);
  assert.doesNotMatch(JSON.stringify(messages),/unrelated-hardware/);
  await session.receive({type:'ready'});
  assert.deepEqual(calls,['deviceStates','dispose']);
  const connect = {type:'connect',device:'emu-allowed',appId:'test.app'};
  await assert.rejects(session.receive({...connect,device:'unrelated-hardware'}),/选择/);
  await assert.rejects(session.receive(connect),/忙碌/);
  await assert.rejects(session.receive({type:'debugFile',file:'test.yaml',device:connect.device}),/忙碌/);
  for (const confirmed of [false,true]) {
    await assert.rejects(session.receive({type:'debugFailure',confirmed,runId:'old',stepId:'step',
      file:'test.yaml',line:4,device:connect.device}),/原设备/);
  }
  await assert.rejects(session.receive({type:'connect',appId:'../input'}),/应用包名/);
  assert.equal(calls.filter(name => name === 'deviceStates').length,3);
  assert.doesNotMatch(JSON.stringify(messages),/"connected":true/);
  await session.close();
});

test('the browser cannot send a path to run, a YAML body to save or a free-form host command',async t => {
  const {session,root,calls} = await setup(t);
  await session.receive({type:'ready'});
  await assert.rejects(session.receive({type:'runFile',file:'../demo.yaml',device:'emu-allowed'}),/选择/);
  await assert.rejects(session.receive({type:'save',name:'browser.yaml',yaml:'arbitrary'}),/录制/);
  await assert.rejects(session.receive({type:'runFileWithHap',path:'file.hap'}),/不支持/);
  await assert.rejects(session.receive({type:'openEvidence',path:'elsewhere'}),/不支持/);
  await assert.rejects(session.receive({type:'debugControl',action:'evaluate'}),/已结束/);
  await assert.rejects(session.report('stale'),/报告/);
  assert.deepEqual(await fs.readdir(root),[]);
  assert.deepEqual(calls,['deviceStates','dispose']);
  await session.close();
  await assert.rejects(session.receive({type:'ready'}),/关闭/);
});

test('a second action cannot queue behind an unconfirmed start, cancellation prevents discovery',async t => {
  const {session,calls} = await setup(t);
  const start = session.receive({type:'connect',device:'emu-allowed',appId:'test.app'});
  const pending = assert.rejects(session.receive({type:'clear'}),/当前操作/);
  await session.receive({type:'stop'});
  await Promise.all([pending,start]);
  assert.deepEqual(calls,[]);
  await session.close();
});

test('device discovery failure is distinct from no targets, invalidates the list and permits retry', async t => {
  const {root} = await setup(t);
  const messages: object[] = [];
  let attempt = 0;
  const session = new WebSession({
    project:await WorkbenchProject.open(root), tools:{cliDirectory:'',javaPath:'',hdcPath:''}, watches:[],
  }, event => messages.push(event), async () => {
    if (++attempt === 1) throw new Error('CLI missing');
    return {
      async request() {
        if (attempt === 2) throw new Error('HDC unavailable');
        return {flowDebugVersion:1, devices:[]};
      },
      async dispose() {},
    };
  });
  t.after(() => session.close());
  await assert.rejects(session.receive({type:'ready'}), /CLI missing/);
  assert.deepEqual(messages.at(-1), {type:'devices',devices:[],failed:true});
  await assert.rejects(session.receive({type:'listDevices'}), /HDC unavailable/);
  assert.deepEqual(messages.at(-1), {type:'devices',devices:[],failed:true});
  await session.receive({type:'listDevices'});
  assert.deepEqual(messages.at(-1), {type:'devices',devices:[]});
});

test('web checks disambiguate sibling sources, preserve columns and only annotate verified text', () => {
  const folder = path.resolve('suite');
  const left = path.join(folder,'left','item.yaml'), right = path.join(folder,'right','item.yaml');
  const common = {code:'UNSUPPORTED_COMMAND', message:'blocked', line:3, severity:'error' as const};
  const output = describeCheckResult(folder, {status:'blocked', assets:[], diagnostics:[
    {...common,file:left}, {...common,file:right,column:5,code:'FLOW_SYNTAX'},
    {...common,file:path.resolve('outside','hidden.yaml')},
  ]}, file => file === left ? 'appId: demo\n---\n- launchApp:\n    clearKeychain: true' : undefined);
  assert.match(output,/left\/item\.yaml 第 3 行 · blocked\n.*钥匙串/);
  assert.match(output,/right\/item\.yaml 第 3 行 第 5 列/);
  assert.doesNotMatch(output,/outside/);
  assert.equal(output.match(/钥匙串/g)?.length,1);
});
