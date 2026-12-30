import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { pathKey } from '../src/file-path';
import { checkedPath, failureDebugPlan } from '../src/failure-debug';
import type { InteractiveRun } from '../src/interactive-run';
import { replayFileHash } from '../src/replay-evidence';

test('debug route preserves child repetitions, CRLF offsets and all script hashes', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'failure-route-'));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const entry = path.join(root,'main.yaml'), child = path.join(root,'child.yaml'), script = path.join(root,'check.js');
  const yaml = 'appId: a.b\n---\n- runFlow: child.yaml\n';
  const detail = 'appId: a.b\r\n---\r\n- runScript: check.js\r\n- assertVisible: 确认\r\n';
  const files = new Map([[entry,yaml],[child,detail],[script,'output.count = 1']]);
  const hashes = new Map<string,string>();
  for (const [file, text] of files) {
    await fs.writeFile(file,text);
    hashes.set(pathKey(file), replayFileHash(Buffer.from(text)));
  }
  const main = {file:entry,hash:hashes.get(pathKey(entry))!,offset:yaml.indexOf('runFlow'),command:'RunFlowCommand'};
  const sub = {file:child,hash:hashes.get(pathKey(child))!,offset:detail.indexOf('assert'),command:'AssertConditionCommand'};
  const route = [main,sub,{...sub,offset:detail.indexOf('runScript'),command:'RunScriptCommand'},sub];
  const actual = await checkedPath(root,entry,hashes,route);
  assert.deepEqual(actual.map(step => step.line),[3,4,3,4]);
  assert.equal(actual.at(-1)?.file,child);
  await assert.rejects(checkedPath(root,entry,hashes,[{...sub, offset:detail.length}]));
  await assert.rejects(checkedPath(root,entry,hashes,[{...sub, hash:main.hash}]));
  const missing = new Map(hashes);
  missing.delete(pathKey(script));
  await assert.rejects(checkedPath(root,entry,missing,route));
  await fs.writeFile(script,'output.count = 2');
  await assert.rejects(checkedPath(root,entry,hashes,route),/依赖已修改/);
});

test('stale run, wrong step, unresolved release, draft and install tasks are not launch targets', async () => {
  const old = {viewId:'run', status:'失败', attempt:{}, releaseConfirmed:true, failure:'step', canRepeat:async () => true};
  const request = {input:{flowPath:'main.yaml'}};
  const check = (run:unknown, id='run', step='step') => assert.rejects(failureDebugPlan(run as InteractiveRun,id,step));
  await check(old, 'another');
  await check(old,'run','another');
  await check({...old, releaseConfirmed:false});
  await check({...old, canRepeat:async () => false});
  for (const input of [{yaml:'draft'}, {hapPreparation:{}}, {additionalFlows:['child']}, {gitSelection:{}}]) {
    await check({...old,request:{input:{...request.input,...input}}});
  }
});
