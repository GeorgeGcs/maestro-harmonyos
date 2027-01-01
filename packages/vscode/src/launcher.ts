import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { execFile, spawn, ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { randomUUID } from 'node:crypto';
import type { DebugLaunch } from './flow-debug';
import { Connection } from './protocol';
import { HapPreparation, hapArgs, HapReceiptError, verifyHapReceipt } from './hap-preparation';
import { Launch } from './bridge';
import { ReplayFailure } from './replay-evidence';
import { CalibrationQuery, parseCalibration } from './visual-calibration';
import { ImpactQuery, parseImpact } from './flow-impact';
import { parseSuiteInputs } from './flow-dependencies';
import { pathKey } from './file-path';
import { syntaxLocation, syntaxSummary } from './syntax-location';
import { CheckProcess, FlowCheck, parseFlowCheck, parseSyntaxJson, syntax, unsupported } from './flow-check';

export interface ToolSettings {
  cliDirectory: string;
  javaPath: string;
  hdcPath: string;
  deviceStateDirectory?: string;
  hostRecordingFfmpeg?: string;
  hostRecordingDeduplicateFrames?: boolean;
}
function cliDirectory(root: string, settings: ToolSettings): string {
  return settings.cliDirectory ? path.resolve(root, settings.cliDirectory) : path.join(root, '.upstream', 'maestro', 'maestro-cli', 'build', 'install', 'maestro');
}
export async function javaLaunch(root: string, settings: ToolSettings, args: string[], connection?: Connection): Promise<Launch> {
  const distribution = cliDirectory(root, settings);
  const libraries = await fs.readdir(path.join(distribution, 'lib')).catch(() => { throw new Error('找不到 Maestro CLI 的 lib 目录。请先构建 installDist，或设置 harmonyosRecorder.cliDirectory。'); });
  if (!libraries.some(name => name.endsWith('.jar'))) throw new Error('CLI 目录没有 JAR，请先完成 installDist 构建。');
  const java = settings.javaPath || (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java');
  if (/\.(cmd|bat)$/i.test(java) || java.includes('\0')) throw new Error('javaPath 必须是原生 Java 可执行文件。');
  const env: NodeJS.ProcessEnv = { ...process.env, MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true' };
  delete env.MAESTRO_HARMONYOS_INTERACTIVE;
  if (settings.hdcPath) env.MAESTRO_HARMONYOS_HDC = settings.hdcPath;
  if (settings.deviceStateDirectory) {
    const state = settings.deviceStateDirectory;
    if (!path.isAbsolute(state) || /^[\\/]{2}/.test(state) || state.includes('\0') ||
        !(await fs.lstat(state).catch(() => undefined))?.isDirectory()) {
      throw new Error('请将 deviceStateDirectory 设为已创建的本机设备状态目录绝对路径。');
    }
    const inherited = env.MAESTRO_HARMONYOS_SHARED_DEVICE_STATE?.trim();
    if (inherited && path.relative(inherited, state) !== '') {
      throw new Error('deviceStateDirectory 与 MAESTRO_HARMONYOS_SHARED_DEVICE_STATE 不一致，请统一设备状态目录。');
    }
    env.MAESTRO_HARMONYOS_SHARED_DEVICE_STATE = path.normalize(state);
  }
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

function inspected(code: number, stdout: string, stderr: string): CheckProcess {
  // The VM prints these before running main(). Never expose the environment option values.
  const clean = stderr.replace(/^(?:(?:Picked up (?:JAVA_TOOL_OPTIONS|_JAVA_OPTIONS)|NOTE: Picked up JDK_JAVA_OPTIONS):[^\r\n]*(?:\r?\n|$))+/, '');
  return { code, stdout, output: [stdout, clean].map(value => value.trim()).filter(Boolean).join('\n') };
}

async function inspectInput(launch: Launch, maxBuffer: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { args, options } = syntax.javaArguments(launch);
  const common = { cwd: launch.cwd, env: { ...launch.env, MAESTRO_DISABLE_UPDATE_CHECK: 'true' }, shell: false,
    windowsHide: true, timeout: 30000, signal };
  return new Promise<CheckProcess>((resolve, reject) => {
    if (!options.windowsVerbatimArguments) {
      execFile(launch.executable, args, { ...common, maxBuffer }, (error, stdout, stderr) => {
        // On timeout execFile can include all stderr (including JVM options) in error.message.
        if (error?.killed || error?.signal) { reject(new Error('Maestro 检查器已超时或被终止。')); return; }
        if (error && typeof error.code !== 'number') { reject(error); return; }
        resolve(inspected(error ? Number(error.code) : 0, stdout, stderr));
      });
      return;
    }
    // execFile does not pass argv0 through to spawn, breaking Java paths containing spaces.
    const child = spawn(launch.executable, args, { ...common, ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    const read = (stream: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      stream.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes <= maxBuffer) chunks.push(chunk);
        else {
          child.kill();
          reject(new Error('Maestro 检查器的输出超出大小限制。'));
        }
      });
      stream.once('error', reject);
      return () => Buffer.concat(chunks).toString('utf8');
    };
    const stdout = read(child.stdout), stderr = read(child.stderr);
    child.once('error', reject);
    child.once('close', code => {
      if (child.killed || code == null) reject(new Error('Maestro 检查器已超时或被终止。'));
      else resolve(inspected(code, stdout(), stderr()));
    });
  });
}

export async function inspectCalibration(root: string, settings: ToolSettings, query: CalibrationQuery, signal?: AbortSignal) {
  const regions = !!query.regions || process.env.MAESTRO_HARMONYOS_VISUAL_REGIONS?.trim().toLowerCase() === 'required';
  const launch = await javaLaunch(root, settings, ['harmonyos-calibrate', '--root', root, '--diffs', ...(regions ? ['--regions'] : []),
    '--baseline=' + query.baseline, '--threshold=' + query.threshold,
    ...query.normal.map(s => '--normal=' + s), ...query.changed.map(f => '--changed=' + f)]);
  return parseCalibration(await inspectInput(launch, 12 * 1024 * 1024, signal), { ...query, regions });
}

export async function inspectImpact(root: string, settings: ToolSettings, query: ImpactQuery, signal?: AbortSignal) {
  const launch = await javaLaunch(root, settings, ['harmonyos-impact', '--root', root,
    ...query.suites.map(s => '--suite=' + s), ...query.changed.map(f => '--changed=' + f),
    ...(query.since === undefined ? [] : ['--changed-since=' + query.since])]);
  return parseImpact(await inspectInput(launch, 4 * 1024 * 1024, signal), query);
}

export async function suiteInputs(root: string, settings: ToolSettings, directory: string, signal?: AbortSignal) {
  const launch = await javaLaunch(root, settings, ['harmonyos-flow-inputs', '--', path.resolve(directory)]);
  const { code, stdout, output } = await inspectInput(launch, 4 * 1024 * 1024, signal);
  if (code !== 0) throw new Error('未能确认套件范围，已取消回放。请先保存修改并核对 CLI 版本。' + syntaxSummary(output));
  return parseSuiteInputs(directory, stdout);
}

// An older installDist should not start three JVMs on every save. Re-probe on a CLI switch or rebuild.
let lastChecker: { identity?: string; noOffline?: boolean; noJson?: boolean } = {};
async function checkerCapabilities(lib: string, java: string) {
  const candidates = (await fs.readdir(lib)).filter(name => /^maestro-cli(?:-.*)?\.jar$/.test(name));
  if (candidates.length !== 1) return lastChecker = {} as typeof lastChecker;
  const jar = path.join(lib, candidates[0]);
  const stat = await fs.stat(jar, { bigint: true });
  const identity = JSON.stringify([java, jar, String(stat.dev), String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]);
  if (lastChecker.identity !== identity) lastChecker = { identity };
  return lastChecker;
}

export async function checkFlowSyntax(root: string, settings: ToolSettings, file: string, signal?: AbortSignal): Promise<FlowCheck> {
  const launch = await javaLaunch(root, settings, []);
  const capabilities = await checkerCapabilities(path.join(cliDirectory(root, settings), 'lib'), launch.executable);
  const check = (...args: string[]) =>
    inspectInput({ ...launch, args: [...launch.args, ...args, '--', file] }, 4 * 1024 * 1024, signal);
  if (!capabilities.noOffline) {
    const offline = await check('harmonyos-check', '--format', 'json');
    if (!unsupported(offline, 'harmonyos-check')) {
      const result = parseFlowCheck(offline);
      // The offline checker sometimes only identifies the file. Keep its decision and asset checks.
      const unlocated = result.diagnostics.filter(issue => issue.code === 'FLOW_SYNTAX' && !issue.line);
      if (!unlocated.length || capabilities.noJson || !(await fs.stat(file)).isFile()) return result;
      try {
        const detail = await check('check-syntax', '--format', 'json');
        if (unsupported(detail, '--format')) capabilities.noJson = true;
        if (detail.code !== 1) return result;
        const findings = syntax.decodeSyntax(detail, root, [file]).entries[0].diagnostics;
        result.diagnostics = result.diagnostics.flatMap(issue => {
          if (!unlocated.includes(issue)) return [issue];
          const matches = findings.filter(finding => pathKey(finding.file) === pathKey(issue.file));
          return matches.length ? matches.map(finding => ({ ...finding, code: issue.code })) : [issue];
        });
      } catch {
        signal?.throwIfAborted();
        // A missing or malformed supplemental report cannot clear the original blocking error.
      }
      return result;
    }
    capabilities.noOffline = true;
  }
  if ((await fs.stat(file)).isDirectory()) throw new Error('当前 CLI 不支持套件离线检查。请更新配套 CLI，或选择单个 Flow 检查语法。');
  if (!capabilities.noJson) {
    const syntax = await check('check-syntax', '--format', 'json');
    if (!unsupported(syntax, '--format')) return parseSyntaxJson(syntax, root);
    capabilities.noJson = true;
  }
  const { code, stdout, output } = await check('check-syntax');
  if (code === 0 && stdout.trim() === 'OK') return { status: 'passed', diagnostics: [], assets: [], syntaxOnly: true };
  if (code === 1) {
    const location = await syntaxLocation(output, file, root);
    if (location || syntaxSummary(output) === 'Maestro code is empty.') return {
      status: 'blocked', assets: [], syntaxOnly: true,
      diagnostics: [{ severity: 'error', code: 'FLOW_SYNTAX', file, message: location?.message ?? syntaxSummary(output),
        line: (location?.line ?? 0) + 1, column: (location?.column ?? 0) + 1 }],
    };
  }
  throw new Error(`Maestro 语法检查未返回结果（退出码 ${code}）。${output ? syntaxSummary(output) : ''}`);
}

export interface ReplayInput {
  hapPreparation?: HapPreparation;
  yaml?: string; flowPath?: string; additionalFlows?: readonly string[]; env?: readonly string[];
  previousAttemptId?: string;
  gitSelection?: boolean;
  stepTrace?: boolean;
}

export function replayInputs(input: ReplayInput): string | string[] | undefined {
  if (!input.additionalFlows?.length) return input.flowPath;
  if (!input.flowPath) throw new Error('多入口执行缺少首个 Flow。');
  return [input.flowPath, ...input.additionalFlows];
}
export interface ReplayAttempt { artifactsDir: string; attemptDir: string; agent: string; attemptId: string }

export async function replayFlow(root: string, settings: ToolSettings, connection: Connection, yaml: string,
  log: (text: string) => void, onProcess: (process: ChildProcess | null) => void, signal?: AbortSignal): Promise<ReplayFailure & { exitCode: number }> {
  return runFlow(root, settings, connection, { yaml }, log, onProcess, signal);
}

export async function runFlow(root: string, settings: ToolSettings, connection: Connection, input: ReplayInput,
  log: (text: string) => void, onProcess: (process: ChildProcess | null) => void, signal?: AbortSignal,
  onAttempt?: (attempt: ReplayAttempt) => Promise<void>, debug?: DebugLaunch): Promise<ReplayFailure & { exitCode: number }> {
  const check = () => { if (signal?.aborted) throw new Error('任务已停止，未启动新的回放。'); };
  check();
  const artifactsDir = await createRunDirectory(root, 'replay');
  // A first suite must not turn its own evidence into untracked inputs for the second one.
  if (input.gitSelection) await fs.writeFile(path.join(artifactsDir, '.gitignore'), '*\n', { flag: 'wx' });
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
    ...(debug ? ['--harmonyos-debug-port', String(debug.port)] : []),
    ...(input.stepTrace === true ? ['--harmonyos-step-trace'] : []),
    ...hapArgs(input.hapPreparation, artifactsDir),
    ...(input.env ?? []).flatMap(entry => ['-e', entry]), '--', flow, ...(input.additionalFlows ?? [])], connection);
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
    if (input.previousAttemptId) {
      await fs.writeFile(path.join(artifactsDir, 'retest-of.json'), JSON.stringify({
        schemaVersion: 1, attemptId, previous: input.previousAttemptId,
      }) + '\n', { flag: 'wx' });
    }
    await fs.mkdir(agent);
    await onAttempt({ artifactsDir, attemptDir, agent, attemptId });
  }
  check();
  log(`回放产物：${artifactsDir}\n`);
  const output = createWriteStream(path.join(artifactsDir, 'cli.log'), { flags: 'wx' });
  const { args, options } = syntax.javaArguments(launch);
  const spawnOptions = { cwd: root, env: launch.env, ...options, shell: false, windowsHide: true };
  const child = debug ? spawn(launch.executable, args, { ...spawnOptions, stdio: 'pipe' })
    : spawn(launch.executable, args, { ...spawnOptions, stdio: ['ignore', 'pipe', 'pipe'] });
  if (debug && child.stdin) {
    // An early CLI rejection closes stdin. The normal exit/result path reports it.
    child.stdin.on('error', () => undefined);
    child.stdin.end(debug.token + '\n');
  }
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
    if (input.hapPreparation && exitCode === 0) {
      await verifyHapReceipt(artifactsDir, connection.deviceId, input.hapPreparation);
    }
    if (onAttempt) {
      await fs.writeFile(path.join(artifactsDir, 'editor-exit.json'),
        JSON.stringify({ schemaVersion: 1, runId, attemptId, exitCode }) + '\n', { flag: 'wx' })
        .catch(() => log('未能保存本次进程退出码，历史记录仅可查看。\n'));
    }
    return { exitCode, artifactsDir, attemptDir };
  } catch (error) {
    if (error === spawnError || forcedStop || error instanceof HapReceiptError) throw error;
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
