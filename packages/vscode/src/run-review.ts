import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { object } from './protocol';
import { boundedRead, localFile, replayFileHash } from './replay-evidence';
import { pathKey } from './file-path';
import { workspacePath, type ImpactSuite } from './flow-impact';
import type { ReplayAttempt } from './launcher';

const sha = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const attemptDirName = /^replay-\d{4}-\d\d-\d\dT[\d-]+Z-[0-9a-f-]{36}$/i;
const sizeLimit = 16 * 1024 * 1024;
export type ReviewFlow = { file: string; digest: string; passed: boolean | null; step?: string };
export interface TraceLocation { file: string; hash: string; offset: number; command: string }
export interface Review {
  debugPath?: TraceLocation[];
  attempt: ReplayAttempt;
  status: 'passed' | 'failed' | 'cancelled' | 'unknown' | 'blocked';
  deviceId: string;
  released: boolean;
  flows: ReviewFlow[];
  reason?: string;
  sources: string[];
  files: Map<string, string>;
  inputHash: string;
  previous?: string;
}

function requireData(ok: unknown): asserts ok {
  if (!ok) throw new Error('运行记录缺失、损坏或不属于本次任务。请查看原始报告。');
}

async function verified(root: string, relative: string, digest?: unknown, limit = sizeLimit) {
  const file = await localFile(root, relative);
  requireData(file);
  const bytes = await boundedRead(file, limit);
  if (digest !== undefined) requireData(typeof digest === 'string' && sha.test(digest) && replayFileHash(bytes) === digest);
  return bytes;
}

async function directories(root: string, accept: RegExp, limit: number) {
  const out: string[] = [];
  const handle = await fs.opendir(root);
  let count = 0;
  for await (const entry of handle) {
    if (++count > 10000) throw new Error('历史记录过多，请先归档旧目录。');
    if (entry.isDirectory() && !entry.isSymbolicLink() && accept.test(entry.name)) out.push(entry.name);
    if (out.length > limit) throw new Error('运行目录包含多个任务，无法确认归属。');
  }
  return out;
}

export async function historyNames(root: string) {
  const base = path.join(root, 'artifacts', 'recorder');
  const safe = await fs.realpath(root);
  if (pathKey(await fs.realpath(base).catch(() => '')) !== pathKey(path.join(safe, 'artifacts', 'recorder'))) return [];
  return (await directories(base, attemptDirName, 10000)).sort().reverse().slice(0, 100);
}

export async function historyAttempt(root: string, name: string): Promise<ReplayAttempt> {
  requireData(attemptDirName.test(name));
  const artifactsDir = path.join(root, 'artifacts', 'recorder', name);
  const agent = path.join(artifactsDir, 'agent');
  const runs = path.join(agent, 'runs');
  requireData(pathKey(await fs.realpath(runs)) === pathKey(path.join(await fs.realpath(root), 'artifacts', 'recorder', name, 'agent', 'runs')));
  const [run] = await directories(runs, uuid, 1);
  requireData(run);
  const [attemptId] = await directories(path.join(runs, run), uuid, 1);
  requireData(attemptId);
  return { artifactsDir, agent, attemptDir: path.join(runs, run, attemptId), attemptId };
}

// Bind each top-level outcome to an intact trace. A failed child or an earlier retry is not an entry.
function readTrace(bytes: Buffer, attempt: ReplayAttempt, root: string, files: Map<string, string>) {
  const rows: unknown[] = bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  const [start, ...events] = rows;
  requireData(object(start) && start.protocol === 'maestro.harmonyos.retry-trace' && start.schemaVersion === 2 &&
    start.event === 'traceStarted' && start.runId === path.basename(path.dirname(attempt.attemptDir)) &&
    start.attemptId === attempt.attemptId && typeof start.flowExecutionId === 'string' && uuid.test(start.flowExecutionId) &&
    typeof start.flowPath === 'string' && path.isAbsolute(start.flowPath) && typeof start.flowSha256 === 'string' &&
    files.get(pathKey(start.flowPath)) === start.flowSha256);
  const file = path.relative(root, start.flowPath).split(path.sep).join('/');
  requireData(workspacePath(file) && /\.ya?ml$/i.test(file));
  const finished = events.at(-2), complete = events.at(-1);
  requireData(object(complete) && complete.event === 'traceCompleted' && complete.expectedEventCount === events.length &&
    object(finished) && finished.event === 'flowFinished' && (typeof finished.success === 'boolean' || finished.success === null) &&
    (finished.expectedEventCount === undefined || finished.expectedEventCount === events.length));
  let failedStep: string | undefined;
  const sequences = new Map<string, number>();
  const open = new Set<string>(), failed = new Set<string>();
  let interrupted = false;
  for (const [i, e] of events.entries()) {
    requireData(object(e) && e.sequence === i && e.flowExecutionId === start.flowExecutionId);
    if (i < events.length - 2) requireData(e.event !== 'traceCompleted' && e.event !== 'flowFinished');
    if (e.event === 'stepStarted') {
      requireData(typeof e.stepId === 'string' && uuid.test(e.stepId) && !sequences.has(e.stepId) && e.executionSequence === sequences.size);
      sequences.set(e.stepId, e.executionSequence);
      open.add(e.stepId);
    }
    if (e.event === 'stepFinished' || e.event === 'stepInterrupted') {
      requireData(typeof e.stepId === 'string' && open.delete(e.stepId) && e.executionSequence === sequences.get(e.stepId));
      if (e.event === 'stepInterrupted') interrupted = true;
      else if (e.outcome === 'Failed') {
        failed.add(e.stepId);
        failedStep = e.stepId;
      }
    }
  }
  requireData(!open.size);
  const flow: ReviewFlow = { file, digest: start.flowSha256, passed: interrupted ? null : finished.success };
  if (flow.passed === false) flow.step = failedStep;
  return { flow, sequences, failed, events, execution: start.flowExecutionId };
}

// Match the failed child to the final reported failure, not a previous attempt
// at the same line. Ignore generated configuration just like the CLI debugger.
function debugPrefix(events: unknown[], failed: Set<string>, reported: string | null, target: string, files: Map<string, string>) {
  if (reported !== null && (!failed.has(target) || !failed.has(reported))) return;
  const parents = new Set<number>();
  const pathSteps: TraceLocation[] = [];
  for (const e of events) {
    if (!object(e) || e.event !== 'stepStarted') continue;
    if (e.stepId === reported || typeof e.parentExecutionSequence === 'number' && parents.has(e.parentExecutionSequence)) {
      parents.add(e.executionSequence as number);
    }
    if (e.sourceOrigin === 'generated' || e.commandName === 'ApplyConfigurationCommand') {
      if (e.stepId === target) return;
      continue;
    }
    const { sourceIdentity: file, sourceSha256: hash, sourceOffset: offset, commandName: command } = e;
    if (e.sourceOrigin !== 'yaml' || typeof file !== 'string' || !path.isAbsolute(file) ||
        typeof hash !== 'string' || files.get(pathKey(file)) !== hash ||
        typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
        typeof command !== 'string' || !/^[\w$]{1,128}$/.test(command)) return;
    pathSteps.push({ file, hash, offset, command });
    if (e.stepId === target) return reported === null || parents.has(e.executionSequence as number) ? pathSteps : undefined;
  }
}

export async function reviewRun(root: string, attempt: ReplayAttempt, debugStep?: string,
    options: { onTrace?: (execution: string, file: string, events: unknown[]) => void; completed?: boolean } = {}): Promise<Review> {
  const completed = options.completed === true && !!debugStep;
  const { attemptDir: dir, attemptId, agent, artifactsDir } = attempt;
  const runId = path.basename(path.dirname(dir));
  requireData(uuid.test(runId) && uuid.test(attemptId) && path.basename(dir) === attemptId);
  const manifest = JSON.parse((await verified(dir, 'agent-manifest.json')).toString('utf8'));
  requireData(manifest.schemaVersion === 1 && manifest.runId === runId && manifest.attemptId === attemptId && Array.isArray(manifest.files));
  async function snapshot(file: string, kind?: string) {
    const refs = manifest.files.filter((item: unknown) => object(item) && item.path === file);
    requireData(refs.length === 1 && typeof refs[0].sha256 === 'string');
    const doc = JSON.parse((await verified(dir, file, refs[0].sha256)).toString('utf8'));
    if (!kind) return doc;
    requireData(doc.schemaVersion === 1 && doc.protocol === 'maestro.harmonyos.agent' && doc.kind === kind &&
      doc.data?.runId === runId && doc.data?.attemptId === attemptId);
    return doc.data;
  }

  const result = await snapshot('result.json', 'runResult');
  const index = await snapshot('evidence-index.json', 'evidenceIndex');
  const input = await snapshot('input.json');
  requireData(result.input?.path === 'input.json' && result.input.sha256 === manifest.files.find((f: { path: string }) => f.path === 'input.json').sha256 &&
    typeof result.deviceId === 'string' && input.deviceId === result.deviceId && Array.isArray(index.entries) &&
    ['passed', 'failed', 'cancelled', 'blocked', 'unknown'].includes(result.status));
  const marker = await localFile(agent, attemptId + '.released');
  const released = !!marker && (await fs.stat(marker)).size === 0 && result.cleanup?.state === 'complete' &&
    Array.isArray(result.cleanup.errors) && !result.cleanup.errors.length;
  const flows: ReviewFlow[] = [], files = new Map<string, string>(), sources: string[] = [];
  const review: Review = { attempt, status: result.status, deviceId: result.deviceId, released,
    flows, files, sources, inputHash: result.input.sha256 };
  const parent = await localFile(artifactsDir, 'retest-of.json');
  if (parent) {
    const doc = JSON.parse((await boundedRead(parent, 1024)).toString('utf8'));
    requireData(doc.schemaVersion === 1 && doc.attemptId === attemptId && typeof doc.previous === 'string' && uuid.test(doc.previous));
    review.previous = doc.previous;
  }
  review.reason = result.status === 'blocked' ? '未开始，运行前检查未通过' :
    !released ? '尚未核实设备释放，禁止从历史记录复测' :
    completed ? (result.status === 'passed' && result.error == null && result.failedStepId == null ? undefined : '仅支持已通过的运行') :
    result.status !== 'failed' ? ({ passed: '运行通过', cancelled: '已停止' } as Record<string, string>)[result.status] ?? '执行结果未知' :
    result.error?.code !== 'ASSERTION_FAILED' ? '仅对已确认的断言失败提供局部复测' : undefined;

  const exit = await localFile(artifactsDir, 'editor-exit.json');
  if (exit) {
    const doc = JSON.parse((await boundedRead(exit, 1024)).toString('utf8'));
    requireData(doc.schemaVersion === 1 && doc.attemptId === attemptId && doc.runId === runId && Number.isSafeInteger(doc.exitCode));
    if ((review.status === 'failed' || review.status === 'cancelled') && doc.exitCode !== 1 ||
        review.status === 'passed' && doc.exitCode !== 0) {
      review.reason = '进程退出码与运行结果不一致';
      review.status = 'unknown';
    }
  } else if (!review.reason) review.reason = '未核实进程退出码，仅可查看历史记录';

  if (!Array.isArray(input.request?.sources)) {
    review.reason = '没有可核实的源码清单';
    return review;
  }
  for (const source of input.request.sources) {
    requireData(typeof source.path === 'string' && path.isAbsolute(source.path) && Array.isArray(source.files));
    sources.push(pathKey(source.path));
    for (const sourceFile of source.files) {
      for (const f of [sourceFile, ...(sourceFile.dependencies ?? [])]) {
        if (typeof f.path !== 'string' || typeof f.sha256 !== 'string' || !sha.test(f.sha256)) continue;
        const key = pathKey(f.path);
        requireData(!files.has(key) || files.get(key) === f.sha256);
        files.set(key, f.sha256);
      }
    }
  }

  const traces = new Map<string, string>(), transport = new Map<string, string>();
  const statuses = new Map<string, string>();
  for (const entry of index.entries) {
    requireData(Array.isArray(entry.evidence));
    if (entry.stepId != null) {
      requireData(typeof entry.stepId === 'string' && uuid.test(entry.stepId) &&
        typeof entry.status === 'string' && !statuses.has(entry.stepId));
      statuses.set(entry.stepId, entry.status);
    }
    for (const item of entry.evidence) {
      if (item.kind !== 'log' || typeof item.path !== 'string') continue;
      const logs = item.path.endsWith('/retry-trace.jsonl') ? traces :
        entry.stepId && item.path === 'transport-' + entry.stepId + '.log' ? transport : undefined;
      if (!logs) continue;
      requireData(item.state === 'available' && typeof item.sha256 === 'string' &&
        (!logs.has(item.path) || logs.get(item.path) === item.sha256));
      logs.set(item.path, item.sha256);
    }
  }
  const steps = new Map<string, number>();
  let budget = 64 * 1024 * 1024;
  for (const [name, digest] of traces) {
    const bytes = await verified(dir, name, digest, Math.min(sizeLimit, budget));
    budget -= bytes.length;
    const { flow, sequences, failed, events, execution } = readTrace(bytes, attempt, root, files);
    options.onTrace?.(execution, flow.file, events);
    if (completed && debugStep && flow.passed && statuses.get(debugStep) === 'passed' &&
        events.some(e => object(e) && e.event === 'stepFinished' && e.stepId === debugStep && e.outcome === 'Completed')) {
      review.debugPath = debugPrefix(events, failed, null, debugStep, files);
    } else if (!completed && debugStep && flow.passed === false && failed.has(result.failedStepId)) {
      review.debugPath = debugPrefix(events, failed, result.failedStepId, debugStep, files);
    }
    requireData(!flows.some(f => f.file === flow.file));
    if (flow.passed === false && failed.has(result.failedStepId)) flow.step = result.failedStepId;
    flows.push(flow);
    for (const [id, number] of sequences) {
      requireData(!steps.has(id));
      steps.set(id, number);
    }
  }
  if (debugStep && statuses.get(debugStep) !== (completed ? 'passed' : 'failed')) review.debugPath = undefined;
  const failures = flows.filter(f => f.passed === false);
  const incomplete = steps.size !== statuses.size || [...steps.keys()].some(id =>
    !statuses.has(id) || statuses.get(id) === 'unknown' || statuses.get(id) === 'cancelled');
  if (['passed', 'failed'].includes(review.status) &&
      (flows.some(f => f.passed === null) || incomplete || review.status === 'passed' && (!flows.length || failures.length))) {
    review.status = 'unknown';
    review.reason = '执行记录不完整或与结果矛盾，请先核对原报告';
  }
  if (review.reason) return review;
  if (completed ? !review.debugPath : typeof result.failedStepId !== 'string' ||
      !failures.some(f => f.step === result.failedStepId) || failures.some(f => !f.step || statuses.get(f.step) !== 'failed')) {
    review.reason = completed ? '无法确认所选步骤的完整执行路径' : '无法将失败步骤对应到完整入口';
    return review;
  }
  const diagnostics = await import(pathToFileURL(path.resolve(__dirname, '../evidence-report/scripts/step-diagnostics.mjs')).href);
  for (const [name, digest] of transport) {
    const step = name.slice('transport-'.length, -4);
    const sequence = steps.get(step);
    requireData(sequence !== undefined);
    const bytes = await verified(dir, name, digest, Math.min(budget, diagnostics.transportLimit));
    budget -= bytes.length;
    const counts = diagnostics.summarizeTransport(bytes.toString('utf8'), sequence);
    if (!counts?.available || counts.unknown || counts.missing || counts.incomplete) {
      review.reason = '存在未确认的设备回执，请先核对现场';
      break;
    }
  }
  return review;
}

export interface SuiteSelection {
  suite: ImpactSuite;
  files: string[];
  entries: string[];
  partial: boolean;
}

export function selectEntries(suite: ImpactSuite, selected: string[]): SuiteSelection {
  if (suite.status === 'blocked' || suite.status === 'error') throw new Error('套件检查未通过，请先处理诊断。');
  const wanted = new Set(selected);
  const entries = suite.entries.filter(e => wanted.has(e.file)).map(e => e.file);
  if (!entries.length || entries.length !== wanted.size) throw new Error('所选入口已变更，请重新载入套件。');
  const partial = entries.length !== suite.entries.length;
  if (partial && (suite.status !== 'exact' || suite.config || suite.entries.some(e => e.ordered))) {
    throw new Error('存在配置、顺序依赖或未确定的引用。请选中整个套件运行。');
  }
  return { suite, entries, files: partial ? entries : [suite.suite], partial };
}

// A historical report provides evidence only. All command arguments come from a newly planned suite.
export function failureSelection(root: string, suites: ImpactSuite[], review: Review, file: string): SuiteSelection {
  if (review.status !== 'failed' || !review.released || review.reason ||
      !review.flows.some(f => f.passed === false && f.file === file && !!f.step)) throw new Error('本次失败未达到复测条件。');
  const matches = suites.filter(s => s.entries.some(e => e.file === file) &&
    [s.suite, file].some(input => review.sources.includes(pathKey(path.resolve(root, input)))));
  if (matches.length !== 1) throw new Error('请先载入原运行所在的套件，确认入口和配置。');
  const suite = matches[0];
  if (suite.status !== 'exact' || suite.config || suite.entries.some(e => e.ordered)) {
    throw new Error('入口受配置、执行顺序或动态引用约束，请检查原始报告后手动运行完整套件。');
  }
  const selection = selectEntries(suite, [file]);
  if (review.sources.includes(pathKey(path.resolve(root, file)))) selection.files = [file];
  return selection;
}

export async function changedInputs(root: string, selection: SuiteSelection, review: Review) {
  const changed = [];
  for (const file of selection.suite.inputs) {
    const digest = review.files.get(pathKey(path.join(root, file)));
    const current = await localFile(root, file);
    if (!current || !digest || replayFileHash(await boundedRead(current, 4 * 1024 * 1024).catch(() => Buffer.alloc(0))) !== digest) {
      changed.push(file);
    }
  }
  return changed;
}
