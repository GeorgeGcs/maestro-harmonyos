import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as os from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { checkFlowSyntax, javaLaunch, replayFlow, runFlow } from '../src/launcher';
const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const processes = require('node:child_process') as typeof import('node:child_process');

test('device state is machine-local and cannot silently override an existing CI directory', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shared-state-'));
  const key = 'MAESTRO_HARMONYOS_SHARED_DEVICE_STATE';
  const before = process.env[key];
  t.after(async () => {
    if (before === undefined) delete process.env[key]; else process.env[key] = before;
    await fs.rm(root, { recursive: true, force: true });
  });
  const lib = path.join(root, 'lib');
  await fs.mkdir(lib);
  await fs.writeFile(path.join(lib, 'test.jar'), '');
  const launch = (deviceStateDirectory?: string) =>
    javaLaunch(root, { cliDirectory: root, javaPath: '', hdcPath: '', deviceStateDirectory }, []);
  delete process.env[key];
  await assert.rejects(launch('relative'), /deviceStateDirectory/);
  await assert.rejects(launch(path.join(lib, 'missing')), /deviceStateDirectory/);
  await assert.rejects(launch(path.join(lib, 'test.jar')), /deviceStateDirectory/);
  assert.equal((await launch(root)).env[key], root);
  process.env[key] = root;
  assert.equal((await launch()).env[key], root);
  await assert.rejects(launch(lib), /不一致/);
});

test('Windows quotes Unicode paths and literal parameters throughout checking and replay', { skip: process.platform !== 'win32' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-args-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const flow = path.join(root, 'demo💡.yaml');
  await fs.mkdir(path.join(root, 'lib'));
  await fs.writeFile(path.join(root, 'lib', 'maestro-cli.jar'), '');
  await fs.writeFile(flow, 'appId: demo\n---\n- back\n');
  const javaPath = path.join(root, 'Program Files', 'java.exe');
  const settings = { cliDirectory: root, javaPath, hdcPath: '' };
  const env = ['MESSAGE=💡?', 'TEXT="hello"\\', 'DIR=D:\\My Files\\\\', 'QUOTE=\\"', 'EMPTY=', 'LITERAL=%PATH% & | ^'];
  let mode = 'offline';
  t.mock.method(processes, 'spawn', (exe: string, args: string[], options: import('node:child_process').SpawnOptions) => {
    assert.equal(exe, javaPath);
    assert.equal(options.argv0, '"' + javaPath + '"');
    assert.equal(options.windowsVerbatimArguments, true);
    assert.equal(options.shell, false);
    assert.equal(args.at(-1), '"' + flow + '"');
    const echo = processes.spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args],
      { ...options, encoding: 'utf8', stdio: 'pipe' });
    assert.equal(echo.status, 0, echo.stderr);
    const actual = JSON.parse(echo.stdout) as string[];
    if (mode === 'test') {
      assert.deepEqual(actual.slice(-env.length * 2 - 2), [...env.flatMap(value => ['-e', value]), '--', flow]);
    } else {
      assert.equal(options.timeout, 30000);
      assert.deepEqual(actual.slice(-5), ['harmonyos-check', '--format', 'json', '--', flow]);
    }
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(),
      killed: mode === 'killed', kill() { this.killed = true; } });
    setImmediate(() => {
      if (mode === 'offline') child.stdout.write(JSON.stringify({ protocol: 'maestro.harmonyos.flow-check', schemaVersion: 1,
        status: 'passed', diagnostics: [], assets: [] }));
      if (mode === 'oversize') child.stderr.write(Buffer.alloc(4 * 1024 * 1024 + 1));
      child.emit('close', child.killed ? 1 : 0);
    });
    return child;
  });
  assert.equal((await checkFlowSyntax(root, settings, flow)).status, 'passed');
  mode = 'killed';
  await assert.rejects(checkFlowSyntax(root, settings, flow), /超时或被终止/);
  mode = 'oversize';
  await assert.rejects(checkFlowSyntax(root, settings, flow), /大小限制/);
  mode = 'test';
  const replay = await runFlow(root, settings, { deviceId: 'fixture', appId: 'demo', artifactsDir: root },
    { flowPath: flow, env }, () => {}, () => {});
  assert.equal(replay.exitCode, 0);
});

test('separates parser diagnostics from JVM startup and CLI failures', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-syntax-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'flow.yaml');
  const cliDirectory = path.join(root, 'cli');
  await fs.mkdir(path.join(cliDirectory, 'lib'), { recursive: true });
  const jar = path.join(cliDirectory, 'lib', 'maestro-cli-2.12.0.jar');
  await fs.writeFile(jar, '');
  await fs.writeFile(file, 'appId: org.example.app\n---\n- back\n');
  const settings = { cliDirectory, javaPath: process.execPath, hdcPath: '' };
  await assert.rejects(checkFlowSyntax(root, settings, file), /检查器未返回有效结果/);

  const execFile = processes.execFile;
  let fixture = "console.log('OK')";
  const called: string[][] = [];
  t.mock.method(processes, 'execFile', (_java: string, args: string[], options: import('node:child_process').ExecFileOptions,
    done: (error: Error | null, stdout: string, stderr: string) => void) => {
    called.push(args.slice(args.indexOf('--platform')));
    assert.equal(options.env?.MAESTRO_DISABLE_UPDATE_CHECK, 'true');
    const unsupported = args.includes('harmonyos-check') ? "Unmatched arguments from index 2: 'harmonyos-check', '--format', 'json', 'flow.yaml'" :
      args.includes('--format') ? "Unknown options: '--format', 'flow.yaml'" : undefined;
    if (unsupported) return done(Object.assign(new Error(), { code: 2 }), '', unsupported);
    return execFile(process.execPath, ['-e', fixture], { ...options, encoding: 'utf8' }, done);
  });
  assert.equal((await checkFlowSyntax(root, settings, file)).status, 'passed');
  assert.deepEqual(called, [
    ['--platform', 'harmonyos', 'harmonyos-check', '--format', 'json', '--', file],
    ['--platform', 'harmonyos', 'check-syntax', '--format', 'json', '--', file],
    ['--platform', 'harmonyos', 'check-syntax', '--', file],
  ]);
  const diagnostic = 'Invalid Command at ' + path.join(path.parse(root).root, 'syntax-checker') + ':3:3';
  fixture = 'console.error(' + JSON.stringify(diagnostic) + '); process.exitCode = 1';
  const invalid = await checkFlowSyntax(root, settings, file);
  assert.equal(invalid.status, 'blocked');
  assert.equal(invalid.diagnostics[0].line, 3);
  assert.equal(invalid.syntaxOnly, true);
  assert.equal(called.length, 4);
  await assert.rejects(checkFlowSyntax(root, settings, root), /不支持套件/);
  await fs.appendFile(jar, 'rebuild');
  fixture = "console.error('Maestro code is empty.'); process.exitCode = 1";
  assert.equal((await checkFlowSyntax(root, settings, file)).status, 'blocked');
  assert.equal(called.length, 7);
  fixture = "console.error('Could not find or load main class'); process.exitCode = 1";
  await assert.rejects(checkFlowSyntax(root, settings, file), /Could not find or load main class/);
});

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
