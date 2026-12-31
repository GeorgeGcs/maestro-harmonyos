import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { reviewedSelector, reviewLayout } from '../src/layout-review';
import { replayEvidence, replayFileHash } from '../src/replay-evidence';

function selector(command: string) {
  const src = 'appId: sample\n---\n- ' + command + '\n';
  return reviewedSelector(src, src.indexOf(command));
}
function tree(...children: Record<string, unknown>[]) {
  return Buffer.from(JSON.stringify({
    attributes: { bounds:'[0,0][1920,1080]' },
    children: children.map(attributes => ({ attributes })),
  }));
}

test('offline counts use the exact scalar under the executing command, including an extended wait', () => {
  const layout = tree(
    { text: '其他', 'resource-id':'app/id/a.b', bounds:'[2,9][50,72]' },
    { hintText:'保存' }, { accessibilityText:'保存' }, { text:'保存', visible:'false' }, { text:'私密输入', id:'CanvasKeyboard' },
  );
  const id = selector("tapOn:\n    id: 'a\\.b'\n    retryTapIfNoChange: false");
  assert.deepEqual(reviewLayout(layout, id), { width:1920, height:1080, nodes:6, keyboard:true, matches:1, area:[2,9,50,72] });
  const text = selector('extendedWaitUntil:\n    visible: 保存\n    timeout: 1200');
  assert.equal(text?.timeoutMs,1200);
  assert.equal(selector('extendedWaitUntil:\n    visible: 保存\n    timeout: ${PARAM}')?.timeoutMs,undefined);
  assert.equal(selector('assertVisible: 保存')?.timeoutMs,undefined);
  const result = reviewLayout(layout, text);
  assert.equal(result?.matches,2);
  assert.equal(result?.area,undefined);
  assert.ok(!JSON.stringify(result).includes('私密输入'));
  assert.equal(reviewLayout(layout, selector('assertNotVisible: 退出'))?.matches,0);
  assert.equal(selector("extendedWaitUntil:\n    notVisible:\n      id: 'a\\.b'")?.field, 'id');
});

test('skip unsupported queries, invalid data and ambiguous syntax instead of inventing zero matches', () => {
  for (const q of ['tapOn: "a.b"', 'inputText: private', 'assertVisible: ${name}', 'tapOn: ".*"', 'tapOn:\n    id: foo\n    index: 0',
    'tapOn:\n    id: foo\n    id: bar', 'assertVisible:\n    text: 确定\n    enabled: true', 'assertVisible: [', 'tapOn: *selector',
    'assertVisible: (a+)+b','tapOn:\n    id: value\n    childOf:\n      text: name']) assert.equal(selector(q), undefined,q);
  assert.equal(reviewedSelector('- tapOn: A\n- tapOn: B', 13)?.value, 'B');
  assert.equal(reviewLayout(tree({text:'ok'}))?.matches, undefined);
  assert.equal(reviewLayout(Buffer.from('{}')), undefined);
  assert.equal(reviewLayout(Buffer.alloc(4 * 1024 * 1024 + 1)),undefined);
  assert.equal(reviewLayout(tree(...Array(20000).fill({}))),undefined);
  assert.equal(reviewLayout(tree({text:'ok', bounds:'[0,-1][45,9]'}),selector('tapOn: ok'))?.area,undefined);
});

async function sample() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'mh-scene-'));
  const root = path.join(base,'run','attempt');
  const failure = { artifactsDir:base, attemptDir:root };
  await fs.mkdir(path.join(root,'sources'),{recursive:true});
  const command = 'assertVisible: 审核';
  const source = 'appId: sample\n---\n- takeScreenshot: before\n- '+command+'\n';
  const hash = replayFileHash(Buffer.from(source));
  const src = 'sources/'+hash+'.yaml';
  await fs.writeFile(path.join(root,src),source);
  const run = { runId:'run', attemptId:'attempt' };
  const at = (n: number) => new Date(Date.UTC(2027,0,1,8,0,n)).toISOString();
  const result = { ...run, status:'failed', failedStepId:'fail', startedAt:at(0), endedAt:at(8) };
  const co = { flowExecutionId:'flow' };
  const begin = { ...run,...co, protocol:'maestro.harmonyos.retry-trace',schemaVersion:2,event:'traceStarted' };
  const context = { retryContext:[{retryInvocationId:'A',retryCommandStepId:'B',tryNo:1}], parentExecutionSequence:1, sourcePath:src,
    sourceSha256:hash, sourceIdentity:'current.yaml' };
  const first = { ...context, executionSequence:2, commandName:'TakeScreenshotCommand', commandIndex:0,stepId:'prior' };
  const last = { ...context, executionSequence:3,commandName:'AssertConditionCommand',commandIndex:1,stepId:'fail',
    sourceOffset:source.indexOf(command) };
  const events: Record<string,unknown>[] = [
    {...first,event:'stepStarted'},{...first,event:'stepFinished',outcome:'Completed'},
    {...last,event:'stepStarted'},{...last,event:'stepFinished',outcome:'Failed',
      elementWaits:[{condition:'visible',satisfied:false,elapsedMs:501,budgetMs:500}]},
    {event:'flowFinished',expectedEventCount:6},{event:'traceCompleted',expectedEventCount:6},
  ].map((e,sequence) => ({ ...co, sequence, elapsedNanos:sequence*1000000000, ...e }));
  function item(name: string, bytes: Buffer, kind: string, phase: string, n: number) {
    return {kind, state:'available',path:name,sha256:replayFileHash(bytes),phase,capturedAt:at(n)};
  }
  const png = Buffer.from('89504e470d0a1a0a','hex');
  const row = async (step: typeof first, phase: string, count: number) => {
    const file = step.stepId;
    const hierarchy = tree(...Array(count).fill({text:'审核'}),{text:'secretValue'});
    await fs.writeFile(path.join(root,file+'.json'), hierarchy);
    await fs.writeFile(path.join(root,file+'.png'), png);
    return {stepId:file,status:file==='fail'?'failed':'passed',
      source:{flow:src,commandName:step.commandName,commandIndex:step.commandIndex},
      evidence:[item(file+'.json',hierarchy,'hierarchy',phase,count),item(file+'.png',png,'screenshot',phase,count)]};
  };
  const entries = [await row(first,'after',1),await row(last,'failure',2)];
  async function save() {
    const saveRecord = (file: string,kind: string,data:unknown) => fs.writeFile(path.join(root,file),JSON.stringify({
      protocol:'maestro.harmonyos.agent',schemaVersion:1,kind,data,
    }));
    const trace = Buffer.from([begin,...events].map(e=>JSON.stringify(e)).join('\n'));
    await fs.writeFile(path.join(root,'retry-trace.jsonl'),trace);
    await saveRecord('result.json','runResult',result);
    await saveRecord('evidence-index.json','evidenceIndex',{ ...run,entries:[...entries,
      {stepId:null,evidence:[item('retry-trace.jsonl',trace,'log','after',5)]}] });
  }
  const read = () => replayEvidence(failure,'fail',true,true);
  return { entries, events, result, begin, at, read, save, root, src, failure,
    remove:() => fs.rm(base,{recursive:true,force:true}) };
}

test('read-only review compares one attempt, without a workspace or device, and exports no tree',async t=>{
  const s = await sample(); t.after(s.remove); await s.save();
  const files = await fs.readdir(s.root);
  const r = await s.read();
  assert.equal(r.scene?.previous?.layout?.matches,1);
  assert.equal(r.scene?.failed.layout?.matches,2);
  assert.equal(r.scene?.previous?.sequence,2);
  assert.match(r.scene!.previous!.image!,/^data:image\/png;base64,/);
  assert.ok(!JSON.stringify(r.scene).includes('secretValue'));
  assert.equal(r.elementWaits?.[0].satisfied,false);
  assert.deepEqual(files,await fs.readdir(s.root));
  assert.equal((await replayEvidence(s.failure,'fail')).scene,undefined);
  assert.equal((await replayEvidence(s.failure,'prior',true,true)).scene,undefined);
});

test('another retry, nested execution, source or an ambiguous index cannot donate a frame',async t=>{
  const s=await sample(); t.after(s.remove);
  for (const changes of [{retryContext:[{retryInvocationId:'A',retryCommandStepId:'B',tryNo:2}]},
    {retryContext:[{}]},{flowScopeOwner:9},{parentExecutionSequence:2},{sourceIdentity:'sibling.yaml'}]) {
    const first=s.events[1]; s.events[1]={...first,...changes}; await s.save();
    assert.equal((await s.read()).scene?.previous,undefined);
    s.events[1]=first;
  }
  s.entries.push(s.entries[0]); await s.save();
  assert.equal((await s.read()).scene?.previous,undefined);
  s.entries.pop();
  s.events[1].sequence=8; await s.save();
  assert.equal((await s.read()).scene,undefined);
});

test('a retry frame must identify the same command, invocation and attempt, independent of key order', async t => {
  const s=await sample(); t.after(s.remove);
  const previous = s.events[0].retryContext;
  for (const [invocation, command, attempt, expected] of [
    ['A','B',1,true],['A','B',2,false],['C','B',1,false],['A','D',1,false],['A','B',0,false],
  ] as const) {
    for (const event of s.events.slice(0,2)) {
      event.retryContext = [{ tryNo:attempt, retryCommandStepId:command, retryInvocationId:invocation }];
    }
    await s.save();
    assert.equal(Boolean((await s.read()).scene?.previous),expected,JSON.stringify([invocation,command,attempt]));
  }
  s.events[0].retryContext=previous;
  s.events[1].retryContext=previous;
  s.events[0].commandIndex=8;
  await s.save();
  assert.equal((await s.read()).scene?.previous,undefined);
  s.events[2].retryContext=[{}];
  await s.save();
  assert.equal((await s.read()).scene,undefined);
});

test('disallow path traversal, mismatched times, modified bytes and truncated traces',async t=>{
  const s=await sample(); t.after(s.remove); await s.save();
  await fs.writeFile(path.join(s.root,'prior.png'),'changed');
  const r=await s.read();
  assert.ok(r.scene?.previous?.unverified);
  assert.equal(r.scene?.previous?.image,undefined);
  s.entries[0].evidence[0].capturedAt=s.at(7); await s.save();
  assert.equal((await s.read()).scene?.previous?.layout,undefined);
  s.entries[1].evidence[0].path='../outside.json'; await s.save();
  assert.equal((await s.read()).scene?.failed.layout,undefined);
  s.events.pop(); await s.save();
  assert.equal((await s.read()).scene,undefined);
  await fs.writeFile(path.join(s.root,s.src),'changed');
  assert.equal((await s.read()).scene,undefined);
});
