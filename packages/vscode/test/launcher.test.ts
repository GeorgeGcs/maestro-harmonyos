import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as os from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { replayFlow, runFlow } from '../src/launcher';
const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const processes = require('node:child_process') as typeof import('node:child_process');

for (const stage of ['mkdir', 'writeFile', 'readdir'] as const) test(`stop during replay preparation (${stage}) never starts Java`, async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-recorder-test-'));
  const distribution = path.join(root, 'cli');
  await fs.mkdir(path.join(distribution, 'lib'), { recursive: true });
  await fs.writeFile(path.join(distribution, 'lib', 'fixture.jar'), '');
  const cancellation = new AbortController();
  let spawns = 0, callbacks = 0;
  context.mock.method(processes, 'spawn', () => { spawns++; throw new Error('Cancelled playback must not spawn'); });
  const original = fs[stage] as (...args: unknown[]) => Promise<unknown>;
  context.mock.method(fs, stage, async (...args: unknown[]) => { const result = await original(...args); cancellation.abort(); return result; });
  try {
    await assert.rejects(replayFlow(root, { cliDirectory: distribution, javaPath: process.execPath, hdcPath: '' },
      { deviceId: 'device', appId: 'org.example.app', abilityName: 'EntryAbility', artifactsDir: root },
      'appId: org.example.app\n---\n- back\n', () => {}, () => { callbacks++; }, cancellation.signal), /停止/);
    assert.equal(spawns, 0); assert.equal(callbacks, 0);
  } finally {
    context.mock.restoreAll();
    assert.ok(path.basename(root).startsWith('maestro-recorder-test-'));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('host recording follows the CLI environment unless the user explicitly sets deduplication', async context => {
  const variable = 'MAESTRO_HARMONYOS_HOST_RECORDING_DEDUPLICATE_FRAMES';
  const original = process.env[variable];
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-recorder-test-'));
  const distribution = path.join(root, 'cli');
  const spawn = processes.spawn;
  context.mock.method(processes, 'spawn', (_executable: string, _args: string[], options: import('node:child_process').SpawnOptions) =>
    spawn(process.execPath, ['-e', `process.stdout.write(process.env.${variable})`], options));
  try {
    await fs.mkdir(path.join(distribution, 'lib'), { recursive: true });
    await fs.writeFile(path.join(distribution, 'lib', 'fixture.jar'), '');
    for (const [inherited, setting, expected] of [['true', undefined, 'true'], ['true', false, 'false'], ['false', true, 'true']] as const) {
      process.env[variable] = inherited;
      let output = '';
      const result = await replayFlow(root, {
        cliDirectory: distribution, javaPath: process.execPath, hdcPath: '', hostRecordingDeduplicateFrames: setting,
      }, { deviceId: 'device', appId: 'org.example.app', abilityName: 'EntryAbility', artifactsDir: root },
        'appId: org.example.app\n---\n- back\n', text => { output += text; }, () => {});
      assert.equal(result.exitCode, 0);
      assert.equal(output.trimEnd().split('\n').at(-1), expected);
    }
  } finally {
    if (original === undefined) delete process.env[variable];
    else process.env[variable] = original;
    context.mock.restoreAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('failed replay log stops only the owned process tree and reports its observed exit', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-replay-log-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root,'lib')); await fs.writeFile(path.join(root,'lib','fixture.jar'), '');
  const cli = Object.assign(new EventEmitter(), { pid: 12345, exitCode: null, signalCode: null,
    stdout: new PassThrough(), stderr: new PassThrough(), kill() { setImmediate(() => cli.emit('close', 1, null)); return true; } });
  let treeStops = 0;
  t.mock.method(processes, 'spawn', (exe: string, args: string[]) => {
    if (exe !== 'taskkill.exe') return cli;
    assert.deepEqual(args, ['/PID', String(cli.pid), '/T', '/F']); treeStops++;
    const killer = new EventEmitter();
    setImmediate(() => { killer.emit('close', 0); cli.emit('close', 1, null); }); return killer;
  });
  const processStates: boolean[] = [];
  await assert.rejects(runFlow(root, { cliDirectory: root, javaPath: process.execPath, hdcPath: '' },
    { deviceId:'fixture',appId:'app',artifactsDir:root }, {yaml:'appId: app'}, () => {}, child => processStates.push(!!child), undefined,
    async ({artifactsDir}) => { await fs.mkdir(path.join(artifactsDir, 'cli.log')); }), /cli.log 写入失败.*CLI 退出已确认/);
  assert.deepEqual(processStates, [true,false]);
  assert.equal(treeStops, process.platform === 'win32' ? 1 : 0);
});

test('interleaved CLI output keeps split UTF-8 intact in the panel and the archived log', async t => {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'maestro-utf8-log-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, 'lib'));
  await fs.writeFile(path.join(root, 'lib', 'fixture.jar'), '');
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  t.mock.method(processes, 'spawn', () => child);
  const chinese = Buffer.from('中'), emoji = Buffer.from('😃');
  let panel = '';
  const result = await replayFlow(root, { cliDirectory: root, javaPath: process.execPath, hdcPath: '' },
    { deviceId: 'fixture', appId: 'org.example.app', artifactsDir: root }, 'appId: org.example.app\n---\n- back\n',
    text => { panel += text; }, process => {
      if (!process) return;
      child.stdout.write(chinese.subarray(0, 1));
      child.stderr.write(emoji.subarray(0, 2));
      child.stdout.write(chinese.subarray(1));
      child.stderr.write(emoji.subarray(2));
      child.emit('close', 0, null);
    });
  assert.equal(result.exitCode, 0);
  assert.equal(await fs.readFile(path.join(result.artifactsDir, 'cli.log'), 'utf8'), '中😃');
  assert.equal(panel.trimEnd().split('\n').at(-1), '中😃');
});
