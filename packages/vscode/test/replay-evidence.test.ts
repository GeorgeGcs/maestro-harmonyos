import { strict as assert } from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { evidenceImage, logTail, verifiedEvidenceBytes, replayEvidence, replayFileHash, verifiedYamlLine } from '../src/replay-evidence';

test('assembles partial reads without losing screenshot bytes or the end of a log', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-short-read-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const screenshot = Buffer.from('89504e470d0a1a0a', 'hex');
  const log = Buffer.from('开始\naction complete\n最后一行\n');
  const screenshotFile = path.join(root, 'step.png');
  const logFile = path.join(root, 'stdout.log');
  await fs.writeFile(screenshotFile, screenshot);
  await fs.writeFile(logFile, log);
  const open = fs.open;
  t.mock.method(require('node:fs/promises'), 'open', async (file: string, flags: string) => {
    const handle = await open(file, flags);
    const read = handle.read.bind(handle);
    Object.assign(handle, {
      read: (buffer: Buffer, offset: number, length: number, position: number) =>
        read(buffer, offset, Math.min(5, length), position),
    });
    return handle;
  });
  const image = { file: screenshotFile, label: 'step', screenshotPhase: 'failure' as const, sha256: replayFileHash(screenshot) };
  const logLink = { file: logFile, label: 'log' };
  assert.deepEqual(await verifiedEvidenceBytes(image), screenshot);
  assert.match((await evidenceImage(image))!.image, /^data:image\/png;base64,/);
  assert.equal(await logTail({ ...logLink, sha256: replayFileHash(log) }), log.toString().trimEnd());
  assert.equal(await logTail(logLink), log.toString().trimEnd());
  await fs.appendFile(screenshotFile, 'unexpected change');
  await assert.rejects(verifiedEvidenceBytes(image), /摘要不符/);
});

test('jumps by the archived UTF-16 offset after VS Code normalizes mixed line endings', () => {
  const source = '\uFEFFappId: demo.target\r\n---\r\n- inputText: "🙂"\n- tapOn: "OK"\r\n';
  const bytes = Buffer.from(source);
  const editor = source.slice(1).replace(/\r\n/g, '\n');
  const offset = source.indexOf('tapOn');
  assert.equal(verifiedYamlLine(bytes, editor, offset, replayFileHash(bytes)), 3);
  assert.equal(verifiedYamlLine(bytes, editor.replace('OK', 'changed'), offset, replayFileHash(bytes)), undefined);
});

test('opens evidence for the reported retry instance and positions its archived YAML', async t => {
  const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harmony-replay-'));
  t.after(() => fs.rm(artifactsDir, { recursive: true, force: true }));
  const runId = 'run', attemptId = 'attempt', flowExecutionId = 'flow';
  const attemptDir = path.join(artifactsDir, runId, attemptId);
  await fs.mkdir(path.join(attemptDir, 'sources'), { recursive: true });
  const yaml = Buffer.from('appId: org.example.app\n---\n- inputText: "测试🙂"\n- assertVisible: "欢迎"\n');
  const sourceSha256 = replayFileHash(yaml);
  const sourcePath = `sources/${sourceSha256}.yaml`;
  const sourceOffset = yaml.toString().indexOf('assertVisible');
  const trace = Buffer.from([
    { event: 'traceStarted', protocol: 'maestro.harmonyos.retry-trace', schemaVersion: 2, runId, attemptId, flowExecutionId },
    ...['first', 'second'].flatMap((stepId, index) => [
      { event: 'stepStarted', flowExecutionId, stepId, executionSequence: index, elapsedNanos: index * 2000000000 },
      { event: 'stepFinished', flowExecutionId, stepId, executionSequence: index, elapsedNanos: index * 2000000000 + 650000000,
        outcome: index === 0 ? 'Completed' : 'Failed', sourcePath, sourceSha256, sourceOffset, retryContext: [{ tryNo: index + 1 }],
        elementWaits: index === 0 ? [] : [{ condition: 'visible', budgetMs: 400, elapsedMs: 550, satisfied: false }] }
    ])
  ].map(event => JSON.stringify(event)).join('\n') + '\n');
  const writeDoc = (file: string, kind: string, data: object) => fs.writeFile(path.join(attemptDir, file),
    JSON.stringify({ protocol: 'maestro.harmonyos.agent', schemaVersion: 1, kind, data: { runId, attemptId, ...data } }));
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const channel = 'step=1 input=1 kind=INPUT_TAP hdc=requested\nstep=1 input=1 kind=INPUT_TAP receipt=unknown';
  await Promise.all([
    fs.writeFile(path.join(artifactsDir, 'cli.log'), 'console'),
    fs.writeFile(path.join(attemptDir, 'retry-trace.jsonl'), trace),
    fs.writeFile(path.join(attemptDir, sourcePath), yaml),
    fs.writeFile(path.join(attemptDir, 'first.png'), 'first screenshot'),
    fs.writeFile(path.join(attemptDir, 'before.png'), png),
    fs.writeFile(path.join(attemptDir, 'second.png'), 'second screenshot'),
    fs.writeFile(path.join(attemptDir, 'transport-second.log'), channel),
    writeDoc('result.json', 'runResult', { failedStepId: 'second' }),
    writeDoc('evidence-index.json', 'evidenceIndex', { entries: [
      { stepId: null, evidence: [{ kind: 'log', state: 'available', path: 'retry-trace.jsonl', sha256: replayFileHash(trace) }] },
      { stepId: 'first', evidence: [{ kind: 'screenshot', state: 'available', phase: 'after', path: 'first.png', sha256: replayFileHash(Buffer.from('first screenshot')) }] },
      { stepId: 'second', error: { message: 'No matching widget' }, evidence: [
        { kind: 'screenshot', state: 'available', phase: 'before', path: 'before.png', sha256: replayFileHash(png) },
        { kind: 'screenshot', state: 'available', phase: 'failure', path: 'second.png', sha256: replayFileHash(Buffer.from('second screenshot')) },
        { kind: 'log', state: 'available', phase: 'after', path: 'transport-second.log', sha256: replayFileHash(Buffer.from(channel)) },
        { kind: 'log', state: 'available', path: 'retry-trace.jsonl', sha256: replayFileHash(trace) },
        { kind: 'log', state: 'available', path: '../../cli.log' }
      ] }
    ] })
  ]);
  const { links, elapsedMs, reason, elementWaits, transportNotes } = await replayEvidence({ artifactsDir, attemptDir });
  assert.deepEqual(links.map(link => path.basename(link.file)), [path.basename(sourcePath), 'cli.log', 'before.png', 'second.png', 'transport-second.log']);
  assert.match(links[4].label, /RPC \/ HDC/);
  assert.equal(await logTail(links[4]), channel);
  assert.match(transportNotes![0], /设备执行结果未知/);
  assert.equal(links[0].offset, sourceOffset);
  assert.match(links[0].label, /第 4 行/);
  assert.equal(reason, 'No matching widget');
  assert.equal(elapsedMs, 650);
  assert.deepEqual(elementWaits, [{ condition: 'visible', budgetMs: 400, elapsedMs: 550, satisfied: false }]);
  assert.equal(links[2].screenshotPhase, 'before');
  assert.equal(links[3].screenshotPhase, 'failure');
  assert.match((await evidenceImage(links[2]))!.image, /^data:image\/png;base64,/);
  await fs.appendFile(links[2].file, 'modified');
  assert.equal(await evidenceImage(links[2]), undefined);
  const completed = await replayEvidence({ artifactsDir, attemptDir }, 'first');
  assert.equal(completed.transportNotes, undefined);
  await fs.writeFile(links[4].file, channel.replace('unknown', 'confirmed'));
  assert.match((await replayEvidence({ artifactsDir, attemptDir })).transportNotes![0], /无法核验/);
  assert.match(completed.links[0].label, /跳到执行 YAML/);
  assert.deepEqual(completed.links.map(link => path.basename(link.file)), [path.basename(sourcePath), 'cli.log', 'first.png']);
  await fs.appendFile(path.join(attemptDir, sourcePath), '# changed\n');
  assert.deepEqual((await replayEvidence({ artifactsDir, attemptDir })).links.map(link => path.basename(link.file)), ['cli.log', 'before.png', 'second.png', 'transport-second.log']);
});

test('uses one verified fault report without attaching events to the wrong retry', async t => {
  const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harmony-fault-'));
  t.after(() => fs.rm(artifactsDir, { recursive: true, force: true }));
  const attemptDir = path.join(artifactsDir, 'run', 'attempt');
  await fs.mkdir(attemptDir, { recursive: true });
  const identity = { runId: 'run', attemptId: 'attempt' };
  const writeDoc = (file: string, kind: string, data: object) => fs.writeFile(path.join(attemptDir, file),
    JSON.stringify({ protocol: 'maestro.harmonyos.agent', schemaVersion: 1, kind, data: { ...identity, ...data } }));
  const file = path.join(attemptDir, 'harmonyos-faults.json');
  const faults = Buffer.from(JSON.stringify({
    protocol: 'maestro.harmonyos.fault-report', schemaVersion: 1, ...identity, appId: 'demo.target',
    flowPath: 'C:\\flows\\main.yaml', state: 'complete', events: [
      { event: 'JS_ERROR', stepId: 'first', reason: 'exception\nstacktrace' },
      { event: 'APP_FREEZE', stepId: null, reason: 'event time uncertain' },
    ],
  }));
  await Promise.all([
    fs.writeFile(file, faults),
    writeDoc('result.json', 'runResult', { failedStepId: 'second' }),
    writeDoc('evidence-index.json', 'evidenceIndex', { entries: [
      { stepId: null, evidence: [{ kind: 'log', state: 'available', path: 'harmonyos-faults.json', sha256: replayFileHash(faults) }] },
      { stepId: 'first', evidence: [] }, { stepId: 'second', evidence: [] },
    ] }),
  ]);
  const replay = { artifactsDir, attemptDir };
  const first = await replayEvidence(replay, 'first');
  assert.deepEqual(first.links.map(link => link.file), [file]);
  assert.deepEqual(first.faultSummaries, ['main.yaml · demo.target · 步骤执行期间 · JS_ERROR · exception']);
  assert.deepEqual((await replayEvidence(replay, 'second')).faultSummaries, []);
  assert.match((await replayEvidence(replay)).faultSummaries?.[1] ?? '', /步骤未确认 · APP_FREEZE/);
  await fs.appendFile(file, '\n');
  assert.deepEqual((await replayEvidence(replay, 'first')).faultSummaries, []);
});

test('indexed logs use the same verified bytes for their preview and full text', async t => {
  const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harmony-step-log-'));
  t.after(() => fs.rm(artifactsDir, {recursive: true, force: true}));
  const dir = path.join(artifactsDir, 'run', 'attempt');
  await fs.mkdir(dir, {recursive: true});
  const body = Buffer.from('可信日志');
  const save = (file: string, kind: string, data: object) => fs.writeFile(path.join(dir, file), JSON.stringify({
    protocol:'maestro.harmonyos.agent', schemaVersion:1, kind, data: {runId:'run', attemptId:'attempt', ...data} }));
  await fs.writeFile(path.join(dir, 'step.log'), body);
  await save('result.json', 'runResult', {failedStepId:'a'});
  await save('evidence-index.json', 'evidenceIndex', {entries:[{stepId:'a',evidence:[
    {kind:'log',state:'available',path:'step.log',sha256:replayFileHash(body)}, {kind:'log',state:'available',path:'step.log'}]}]});
  const { links } = await replayEvidence({ artifactsDir, attemptDir: dir });
  assert.equal(links.length, 1);
  assert.equal(await logTail(links[0]), body.toString());
  await fs.appendFile(links[0].file, ' changed');
  await assert.rejects(verifiedEvidenceBytes(links[0]), /摘要/);
  await assert.rejects(logTail(links[0]), /摘要/);
});
