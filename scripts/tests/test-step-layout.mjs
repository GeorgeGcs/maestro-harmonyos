import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { recordedLayout, stepLayout } from '../step-layout.mjs';

const curr = { startedAt: '2026-12-01T00:00:00Z', endedAt: '2026-12-01T00:03:00Z' };
function node(id, text, x = 2, children = []) {
  return { attributes: { 'resource-id': id, text, bounds: `[${x},0][${x + 4},20]`, type: 'Button' }, children };
}
const tree = children => ({ attributes: { bounds: '[0,0][400,200]' }, children });
function example(first, second) {
  const files = new Map(), entries = [];
  for (const [index, root] of [first, second].entries()) {
    const name = 'step-005-tapOnElement-x[.]y' + (index ? '' : '-before');
    const head = Buffer.alloc(24);
    Buffer.from('89504e470d0a1a0a0000000d49484452','hex').copy(head);
    head.writeUInt32BE(400, 16); head.writeUInt32BE(200, 20);
    for (const [kind, relative, bytes] of [['hierarchy','screen-hierarchy/' + name + '.json', Buffer.from(JSON.stringify(root))],
      ['screenshot','screenshots/' + name + '.png',head]]) {
      const path = 'flows/flow1/' + relative;
      files.set(path,bytes);
      entries.push({ kind, phase: index ? 'after' : 'before', path, sha256: hash(bytes),
        capturedAt: `2026-12-01T00:0${1 + index}:00Z`, state: 'available' });
    }
  }
  return { entries, files, view: () => stepLayout(entries,4,curr,async path => files.get(path)) };
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('the event, source, status and outcome phase must name the same execution', async () => {
  const { entries, files } = example(tree([node('open','')]),tree([]));
  const sourceSha256 = 'd'.repeat(64);
  const flow = `sources/${sourceSha256}.yaml`;
  const event = { event:'stepFinished', outcome:'Completed', commandName:'TapOnElementCommand', commandIndex:1,
    sourcePath:flow, sourceSha256, stepId:'b', executionSequence:4 };
  const entry = { stepId:'b', status:'passed', evidence:entries, source:{ flow, commandName:event.commandName, commandIndex:1 } };
  for (const changed of [{event:'stepInterrupted'},{stepId:'c'},{commandIndex:2},{commandName:''},
    {sourceSha256:'b'.repeat(64)}, {outcome:'Failed'}, {outcome:'Skipped'}]) {
    assert.equal(await recordedLayout(entry,{...event,...changed},4,0,curr,()=>assert.fail()),undefined);
  }
  const load = async path => files.get(path);
  assert.equal((await recordedLayout(entry,event,4,0,curr,load)).before.rows[0].changes[0],'消失');
  entries[2].phase = 'failure';
  assert.deepEqual(await recordedLayout(entry,event,4,0,curr,()=>assert.fail()),{incomplete:true});
});

test('same ID inside distinct containers stays paired across reorder and no UI text reaches the result', async () => {
  const a = (x, caption) => node('rowA', '', x, [node('open',caption,x)]);
  const b = x => node('rowB','',x,[node('open','unchanged',x)]);
  const { view } = example(tree([a(2,'PRIVATE'),b(100)]), tree([b(2),a(100,'CHANGED')]));
  const result = await view();
  assert.equal(result.incomplete,false);
  const button = result.before.rows.find(r=>r.id==='open' && r.scope==='rowA');
  assert.deepEqual(button.changes,['位置或大小','文字']);
  assert.equal(result.after.rows.find(r=>r.index===button.peer).scope,'rowA');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|CHANGED|unchanged/);
});

test('ambiguous, missing, added and disabled controls are counted separately', async () => {
  const duplicate = [node('x','a'),node('x','b')];
  const off = node('stable',''); off.enabled = false;
  const { view } = example(tree([...duplicate,node('gone',''),node('stable','')]),
    tree([node('arrived',''),...duplicate.reverse(),off]));
  const { before, after } = await view();
  assert.equal(before.ambiguous,2);
  assert.equal(before.changed,2);
  assert.deepEqual(before.rows.map(r=>r.changes),[[],[],['消失'],['状态']]);
  assert.deepEqual(after.rows[0].changes,['新增']);
});

test('invalid tree digest, crossed sequence, time, parent, duplicated references and wrong dimensions never borrow a frame', async () => {
  const original = tree([node('secret','secret')]);
  const { entries, files, view } = example(original,original);
  assert.equal(await stepLayout([],1,curr,()=>assert.fail()),undefined);
  assert.deepEqual(await stepLayout(entries,5,curr,()=>assert.fail()),{incomplete:true});
  entries.push({...entries[0]});
  assert.equal((await view()).before,undefined);
  entries.pop();
  const originalPath = entries[0].path;
  entries[0].path = originalPath.replace('flow1/','../');
  assert.equal((await view()).before,undefined);
  entries[0].path = originalPath;
  entries[2].capturedAt = '2026-12-01T00:00:01Z';
  assert.deepEqual(await view(),{incomplete:true});
  entries[2].capturedAt = '2026-12-01T00:02:00Z';
  const png = files.get(entries[1].path);
  png.writeUInt32BE(800,16);
  entries[1].sha256 = hash(png);
  assert.equal((await view()).before.imageHash,undefined);
  files.set(originalPath,Buffer.from('stale'));
  const stale = await view();
  assert.equal(stale.before,undefined);
  assert.deepEqual(stale.after.rows[0].changes,[]);
});

test('unknown text, empty bounds and duplicate IDs outside the displayed subset do not create matches', async () => {
  const original = tree([node('again',''),...Array.from({length:530},(_,n)=>node('item'+n,'')),
    node('<script>','secret'),node('again','',900)]);
  const result = await example(original,original).view();
  assert.equal(result.before.rows.length,512);
  assert.equal(result.before.count,532);
  assert.equal(result.before.ambiguous,1);
  assert.doesNotMatch(JSON.stringify(result),/script|secret/);
  const deep = node('outer','');
  for(let i=0,n=deep;i<257;i++){ n.children=[node('n','')];n=n.children[0]; }
  assert.equal((await example(tree([deep]),tree([])).view()).before,undefined);
});
