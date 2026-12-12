import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { execFile, spawn, ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { randomUUID } from 'node:crypto';
import { Connection } from './protocol';
import { Launch } from './bridge';
import { ReplayFailure } from './replay-evidence';
import { parseSuiteInputs } from './flow-dependencies';
import { syntaxLocation, syntaxSummary, type SyntaxLocation } from './syntax-location';

export interface ToolSettings {
  cliDirectory: string;
  javaPath: string;
  hdcPath: string;
  hostRecordingFfmpeg?: string;
  hostRecordingDeduplicateFrames?: boolean;
}
export async function javaLaunch(root: string, settings: ToolSettings, args: string[], connection?: Connection): Promise<Launch> {
  const distribution = settings.cliDirectory ? path.resolve(root, settings.cliDirectory) : path.join(root, '.upstream', 'maestro', 'maestro-cli', 'build', 'install', 'maestro');
  const libraries = await fs.readdir(path.join(distribution, 'lib')).catch(() => { throw new Error('找不到 Maestro CLI 的 lib 目录。请先构建 installDist，或设置 harmonyosRecorder.cliDirectory。'); });
  if (!libraries.some(name => name.endsWith('.jar'))) throw new Error('CLI 目录没有 JAR，请先完成 installDist 构建。');
  const java = settings.javaPath || (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java');
  if (/\.(cmd|bat)$/i.test(java) || java.includes('\0')) throw new Error('javaPath 必须是原生 Java 可执行文件。');
  const env: NodeJS.ProcessEnv = { ...process.env, MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true' };
  delete env.MAESTRO_HARMONYOS_INTERACTIVE;
  if (settings.hdcPath) env.MAESTRO_HARMONYOS_HDC = settings.hdcPath;
  if (connection) {
    if (connection.abilityName) env.MAESTRO_HARMONYOS_ABILITY = connection.abilityName;
    else delete env.MAESTRO_HARMONYOS_ABILITY;
    if (connection.moduleName) env.MAESTRO_HARMONYOS_MODULE = connection.moduleName;
    else delete env.MAESTRO_HARMONYOS_MODULE;
  }
  return { executable: java, cwd: root, env, args: ['--enable-native-access=ALL-UNNAMED', '-Dfile.encoding=UTF-8', '-classpath', path.join(distribution, 'lib', '*'), 'maestro.cli.AppKt', '--platform', 'harmonyos', ...args] };
}

export async function createRunDirectory(root: string, kind: string): Promise<string> {
  const directory = path.join(root, 'artifacts', 'recorder', `${kind}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`);
  await fs.mkdir(directory, { recursive: true });
  return directory;
}

async function inspectInput(launch: Launch, maxBuffer: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<{ code: number; stdout: string; output: string }>((resolve, reject) => {
    execFile(launch.executable, launch.args, { cwd: launch.cwd, env: launch.env, windowsHide: true,
      timeout: 30000, maxBuffer, signal }, (error, stdout, stderr) => {
      if (error && (typeof error.code !== 'number' || error.killed)) { reject(error); return; }
      resolve({ code: error ? Number(error.code) : 0, stdout, output: [stdout, stderr].map(value => value.trim()).filter(Boolean).join('\n') });
    });
  });
}

export async function suiteInputs(root: string, settings: ToolSettings, directory: string, signal?: AbortSignal) {
  const launch = await javaLaunch(root, settings, ['harmonyos-flow-inputs', '--', path.resolve(directory)]);
  const { code, stdout, output } = await inspectInput(launch, 4 * 1024 * 1024, signal);
  if (code !== 0) throw new Error('未能确认套件范围，已取消回放。请先保存修改并核对 CLI 版本。' + syntaxSummary(output));
  return parseSuiteInputs(directory, stdout);
}

export async function checkFlowSyntax(root: string, settings: ToolSettings, file: string, signal?: AbortSignal):
  Promise<{ valid: boolean; output: string; location?: SyntaxLocation }> {
  const launch = await javaLaunch(root, settings, ['check-syntax', '--', file]);
  const { code, stdout, output } = await inspectInput(launch, 256 * 1024, signal);
  if (code === 0 && /^OK\s*$/m.test(stdout)) return { valid: true, output };
  if (code === 1) {
    const location = await syntaxLocation(output, file, root);
    if (location || syntaxSummary(output) === 'Maestro code is empty.') return { valid: false, output, location };
  }
  throw new Error(`Maestro 语法检查未返回结果（退出码 ${code}）。${output ? syntaxSummary(output) : ''}`);
}

export interface ReplayInput { yaml?: string; flowPath?: string; env?: readonly string[] }
export interface ReplayAttempt { artifactsDir: string; attemptDir: string; agent: string; attemptId: string }

export async function replayFlow(root: string, settings: ToolSettings, connection: Connection, yaml: string,
  log: (text: string) => void, onProcess: (process: ChildProcess | null) => void, signal?: AbortSignal): Promise<ReplayFailure & { exitCode: number }> {
  return runFlow(root, settings, connection, { yaml }, log, onProcess, signal);
}

export async function runFlow(root: string, settings: ToolSettings, connection: Connection, input: ReplayInput,
  log: (text: string) => void, onProcess: (process: ChildProcess | null) => void, signal?: AbortSignal,
  onAttempt?: (attempt: ReplayAttempt) => Promise<void>): Promise<ReplayFailure & { exitCode: number }> {
  const check = () => { if (signal?.aborted) throw new Error('任务已停止，未启动新的回放。'); };
  check();
  const artifactsDir = await createRunDirectory(root, 'replay');
  check();
  const flow = input.flowPath ?? path.join(artifactsDir, 'recorded-flow.yaml');
  if (!input.flowPath) await fs.writeFile(flow, input.yaml ?? '', 'utf8');
  check();
  const agent = path.join(artifactsDir, 'agent');
  const runId = randomUUID(), attemptId = randomUUID();
  const attemptDir = path.join(agent, 'runs', runId, attemptId);
  const launch = await javaLaunch(root, settings, ['--device', connection.deviceId, 'test',
    '--test-output-dir', artifactsDir, '--harmonyos-agent-output', agent,
    '--harmonyos-run-id', runId, '--harmonyos-attempt-id', attemptId,
    ...(input.env ?? []).flatMap(entry => ['-e', entry]), '--', flow], connection);
  if (settings.hostRecordingFfmpeg) {
    if (!path.isAbsolute(settings.hostRecordingFfmpeg) || /[\x00]/.test(settings.hostRecordingFfmpeg)) {
      throw new Error('hostRecordingFfmpeg 需要填写 FFmpeg 可执行文件的绝对路径。');
    }
    launch.env.MAESTRO_HARMONYOS_RECORDING = 'host-frames';
    launch.env.MAESTRO_HARMONYOS_FFMPEG = settings.hostRecordingFfmpeg;
  }
  if (settings.hostRecordingDeduplicateFrames !== undefined) {
    launch.env.MAESTRO_HARMONYOS_HOST_RECORDING_DEDUPLICATE_FRAMES = String(settings.hostRecordingDeduplicateFrames);
  }
  if (onAttempt) {
    launch.env.MAESTRO_HARMONYOS_INTERACTIVE = '1';
    await fs.mkdir(agent);
    await onAttempt({ artifactsDir, attemptDir, agent, attemptId });
  }
  check();
  log(`回放产物：${artifactsDir}\n`);
  const output = createWriteStream(path.join(artifactsDir, 'cli.log'), { flags: 'wx' });
  const child = spawn(launch.executable, launch.args, { cwd: root, env: launch.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stopping: Promise<string> | undefined;
  const stop = () => stopping ??= stopOwnProcess(child);
  const flushed = new Promise<void>((resolve, reject) => {
    output.once('finish', resolve);
    output.once('error', reject);
  });
  let spawnError: Error | undefined;
  child.once('error', failure => { spawnError = failure; });
  const stdoutDecoder = new StringDecoder('utf8');
  const stderrDecoder = new StringDecoder('utf8');
  const appendOutput = (text: string) => {
    if (!text) return;
    if (!output.destroyed && !output.writableEnded) output.write(text, 'utf8');
    log(text);
  };
  for (const source of [child.stdout, child.stderr]) {
    const decoder = source === child.stdout ? stdoutDecoder : stderrDecoder;
    source.on('data', (bytes: Buffer) => appendOutput(decoder.write(bytes)));
  }
  const exit = new Promise<number>(resolve => child.once('close', (code, exitSignal) => {
    onProcess(null);
    appendOutput(stdoutDecoder.end());
    appendOutput(stderrDecoder.end());
    output.end();
    resolve(code ?? (exitSignal ? 130 : 1));
  }));
  async function stopAndObserve(): Promise<string> {
    const scope = await stop();
    let timer: NodeJS.Timeout | undefined;
    const closed = await Promise.race([exit.then(() => true), new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), 3000);
    })]).finally(() => clearTimeout(timer));
    if (!closed) {
      // Do not let a stuck child or its inherited output pipes keep the extension waiting.
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      output.end();
    }
    return `终止结果为「${scope}」。CLI 退出${closed ? '已确认' : '未确认'}。`;
  }
  let completed = false;
  const completion = Promise.all([exit, flushed]).then(result => {
    completed = true;
    return result;
  });
  let forcedStop = false;
  let reportStop!: (error: unknown) => void;
  const aborted = new Promise<never>((_, reject) => { reportStop = reject; });
  const abort = () => {
    if (completed || forcedStop) return;
    forcedStop = true;
    const reason = signal?.reason;
    const message = reason instanceof Error && reason.name !== 'AbortError'
      ? reason.message : '已请求结束本地回放进程，设备释放未确认。';
    void stopAndObserve().then(detail => reportStop(new Error(`${message}${detail}`)), reportStop);
  };
  signal?.addEventListener('abort', abort, { once: true });
  onProcess(child);
  if (signal?.aborted) abort();
  try {
    const [exitCode] = await Promise.race([completion, aborted]);
    if (spawnError) throw spawnError;
    if (forcedStop) await aborted;
    return { exitCode, artifactsDir, attemptDir };
  } catch (error) {
    if (error === spawnError || forcedStop) throw error;
    const detail = await stopAndObserve();
    throw new Error(`cli.log 写入失败：${error instanceof Error ? error.message : error}。${detail}`);
  } finally { signal?.removeEventListener('abort', abort); }
}

export async function stopOwnProcess(child: ChildProcess | null): Promise<string> {
  const running = () => child?.pid && child.exitCode === null && child.signalCode === null;
  if (!child || !running()) return '进程已结束或尚未创建';
  const stopParent = () => {
    try { return running() && child.kill('SIGTERM') ? '已向父进程发出停止信号' : '进程树停止未确认'; }
    catch { return '进程树停止未确认'; }
  };
  if (process.platform !== 'win32') return stopParent();
  return new Promise<string>(resolve => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    let settled = false;
    const complete = (success: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(success ? 'taskkill 已确认终止进程树' : stopParent());
    };
    const timeout = setTimeout(() => { killer.kill(); complete(false); }, 3000);
    killer.once('error', () => complete(false));
    killer.once('close', code => complete(code === 0));
  });
}
