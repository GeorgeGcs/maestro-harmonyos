import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { object } from './protocol';
import { failureScene, FailureScene } from './failure-scene';

export interface ReplayFailure {
  artifactsDir: string;
  attemptDir?: string;
}

export interface ReplayEvidenceLink {
  label: string;
  file: string;
  offset?: number;
  sha256?: string;
  screenshotPhase?: 'before' | 'after' | 'failure';
  comparison?: { stem: string; role: 'expected' | 'actual' | 'diff' };
}

interface ElementWait { condition: 'visible' | 'notVisible'; budgetMs: number; elapsedMs: number; satisfied: boolean }
export interface TraceLayout {
  incomplete: boolean;
  before?: { imageHash?: string };
  after?: { imageHash?: string };
}

export interface ReplayStepEvidence {
  layout?: TraceLayout;
  links: ReplayEvidenceLink[];
  reason?: string;
  elapsedMs?: number;
  elementWaits?: ElementWait[];
  transportNotes?: string[];
  faultSummaries?: string[];
  scene?: FailureScene;
}

export function replayFileHash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function verifiedYamlLine(bytes: Buffer, editorText: string, sourceOffset: number, sha256: string): number | undefined {
  if (replayFileHash(bytes) !== sha256) return;
  const source = bytes.toString('utf8');
  // VS Code normalizes mixed newlines and may omit the BOM from its text model.
  const normalize = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!Number.isSafeInteger(sourceOffset) || sourceOffset < 0 || sourceOffset >= source.length ||
      normalize(source) !== normalize(editorText)) return;
  return normalize(source.slice(0, sourceOffset)).split('\n').length - 1;
}

export async function localFile(root: string, relative: unknown): Promise<string | undefined> {
  if (typeof relative !== 'string' || /[\\:\x00-\x1f]/.test(relative)) return;
  const parts = relative.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[ .]$/.test(part))) return;
  let file = root;
  try {
    for (const part of parts) {
      file = path.join(file, part);
      if ((await fs.lstat(file)).isSymbolicLink()) return;
    }
    if ((await fs.stat(file)).isFile()) return file;
  } catch { /* A capture can be missing or already removed. */ }
}

export async function readRange(handle: fs.FileHandle, position: number, length: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(bytes, filled, length - filled, position + filled);
    if (!bytesRead) break;
    filled += bytesRead;
  }
  return bytes.subarray(0, filled);
}

export async function boundedRead(file: string, limit: number): Promise<Buffer> {
  const handle = await fs.open(file, 'r');
  try {
    const size = (await handle.stat()).size;
    if (size > limit) throw new Error('回放产物超过读取上限。');
    const bytes = await readRange(handle, 0, size + 1);
    if (bytes.length !== size) throw new Error('回放产物正在变化。');
    return bytes;
  } finally { await handle.close(); }
}

export async function verifiedEvidenceBytes(link: ReplayEvidenceLink): Promise<Buffer> {
  const bytes = await boundedRead(link.file, link.screenshotPhase ? 4 * 1024 * 1024 : 32 * 1024 * 1024);
  if (!link.sha256 || replayFileHash(bytes) !== link.sha256) throw new Error('运行证据与索引摘要不符，文件可能已改变。');
  return bytes;
}

export async function logTail(link: ReplayEvidenceLink): Promise<string> {
  if (link.sha256) {
    const bytes = await verifiedEvidenceBytes(link);
    return bytes.subarray(-16384).toString('utf8').trimEnd().split(/\r?\n/).slice(-12).join('\n').slice(-6000);
  }
  const file = link.file;
  const handle = await fs.open(file, 'r');
  try {
    const size = (await handle.stat()).size;
    const offset = Math.max(0, size - 16384);
    const bytes = await readRange(handle, offset, size - offset);
    const lines = bytes.toString('utf8').trimEnd().split(/\r?\n/);
    if (offset && lines.length > 1) lines.shift();
    return lines.slice(-12).join('\n').slice(-6000);
  } finally { await handle.close(); }
}

export async function record(root: string, name: string, kind: string) {
  const file = await localFile(root, name);
  if (!file) return;
  const doc: unknown = JSON.parse((await boundedRead(file, 16 * 1024 * 1024)).toString('utf8'));
  if (object(doc) && doc.protocol === 'maestro.harmonyos.agent' &&
      doc.schemaVersion === 1 && doc.kind === kind && object(doc.data)) return doc.data;
}

export async function replayEvidence(failure: ReplayFailure, stepId?: string, includeFlowFaults = stepId === undefined, review = false): Promise<ReplayStepEvidence> {
  const links: ReplayEvidenceLink[] = [];
  const details: ReplayStepEvidence = { links };
  const consoleLog = await localFile(failure.artifactsDir, 'cli.log');
  if (consoleLog) links.push({ label: '回放控制台日志', file: consoleLog });
  const root = failure.attemptDir;
  if (!root) return details;
  try {
    const result = await record(root, 'result.json', 'runResult');
    const index = await record(root, 'evidence-index.json', 'evidenceIndex');
    if (!result || !index || result.runId !== path.basename(path.dirname(root)) ||
        result.attemptId !== path.basename(root) || result.runId !== index.runId ||
        result.attemptId !== index.attemptId ||
        !Array.isArray(index.entries)) return details;
    const target = stepId ?? result.failedStepId;
    const flowEvidence = index.entries.filter(entry => object(entry) && entry.stepId === null && Array.isArray(entry.evidence))
      .flatMap(entry => entry.evidence as unknown[]);
    const faults = await faultEvidence(root, result, flowEvidence, typeof target === 'string' ? target : undefined, includeFlowFaults);
    details.faultSummaries = faults.summaries;
    links.push(...faults.links);
    if (typeof target !== 'string') return details;
    const entries = index.entries.filter(entry => object(entry) && entry.stepId === target);
    if (entries.length !== 1 || !Array.isArray(entries[0].evidence)) return details;
    const evidence: unknown[] = entries[0].evidence;
    if (object(entries[0].error) && typeof entries[0].error.message === 'string') {
      details.reason = entries[0].error.message.slice(0, 8000);
    }
    for (const item of evidence) {
      if (!object(item) || item.state !== 'available' || typeof item.path !== 'string') continue;
      if (item.kind !== 'screenshot' && item.kind !== 'log') continue;
      const file = await localFile(root, item.path);
      if (!file) continue;
      const name = path.basename(file);
      if (typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) continue;
      const sha256 = item.sha256;
      if (item.kind === 'screenshot' && /\.(png|jpe?g)$/i.test(name)) {
        const match = /(?:^|\/)assert-screenshot\/step-\d{3,}-assertScreenshot(?:-[^/]+)?-(expected|actual|diff)\.png$/.exec(item.path);
        if (match && !(match[1] === 'diff' && item.phase !== 'failure')) {
          const failed = entries[0].status === 'failed' || (entries[0].status == null &&
            (target === result.failedStepId || object(entries[0].error)));
          if (failed && item.phase === 'failure') {
            const role = match[1] as 'expected' | 'actual' | 'diff';
            const stem = item.path.slice(0, -(`-${role}.png`).length);
            links.push({ label: { expected: '基准图', actual: '实际图', diff: '差异图' }[role],
              file, sha256, screenshotPhase: 'failure', comparison: { stem, role } });
          }
          continue;
        }
        const screenshotPhase = item.phase === 'before' || item.phase === 'failure' ? item.phase : 'after';
        links.push({ label: `步骤截图（${screenshotPhase === 'failure' ? '失败时' : screenshotPhase === 'before' ? '执行前' : '执行后'}）`,
          file, screenshotPhase, sha256 });
      } else if (item.kind === 'log' && /\.(log|txt)$/i.test(name) && name !== 'retry-trace.jsonl') {
        const label = name === `transport-${target}.log` ? '步骤通道日志 · RPC / HDC' : `日志 · ${name}`;
        links.push({ label, file, sha256 });
      }
    }
    const traces = [...evidence, ...flowEvidence].filter(item => object(item) && item.kind === 'log' && item.state === 'available' &&
      typeof item.path === 'string' && path.posix.basename(item.path) === 'retry-trace.jsonl');
    const diagnostics = await import(pathToFileURL(path.resolve(__dirname, '../evidence-report/scripts/step-diagnostics.mjs')).href);
    const checkedTraces = new Set<string>();
    let sequence: number | undefined;
    for (const trace of traces) {
      if (!object(trace) || typeof trace.sha256 !== 'string') continue;
      const file = await localFile(root, trace.path);
      if (!file) continue;
      const key = `${file}:${trace.sha256}`;
      if (checkedTraces.has(key)) continue;
      checkedTraces.add(key);
      const bytes = await boundedRead(file, 16 * 1024 * 1024).catch(() => undefined);
      if (!bytes || replayFileHash(bytes) !== trace.sha256) continue;
      let records: unknown[];
      try { records = bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line) as unknown); }
      catch { continue; }
      const [header, ...events] = records;
      if (!object(header) || header.event !== 'traceStarted' || header.protocol !== 'maestro.harmonyos.retry-trace' ||
          header.schemaVersion !== 2 || header.runId !== result.runId || header.attemptId !== result.attemptId) continue;
      const matches = events.filter(event => object(event) && (event.event === 'stepFinished' || event.event === 'stepInterrupted') &&
        event.flowExecutionId === header.flowExecutionId && event.stepId === target);
      if (matches.length !== 1) continue;
      const step = matches[0];
      if (object(step) && Array.isArray(step.elementWaits) && step.elementWaits.length <= 2) {
        details.elementWaits = (step.elementWaits as unknown[]).filter((wait): wait is ElementWait =>
          object(wait) && (wait.condition === 'visible' || wait.condition === 'notVisible') &&
          typeof wait.budgetMs === 'number' && Number.isSafeInteger(wait.budgetMs) && wait.budgetMs >= 0 &&
          typeof wait.elapsedMs === 'number' && Number.isSafeInteger(wait.elapsedMs) && wait.elapsedMs >= 0 &&
          typeof wait.satisfied === 'boolean');
      }
      const starts = events.filter(event => object(event) && event.event === 'stepStarted' &&
        event.flowExecutionId === header.flowExecutionId && event.stepId === target);
      if (object(step) && typeof step.executionSequence === 'number') {
        sequence = step.executionSequence;
        if (starts.length === 1) details.elapsedMs = diagnostics.stepDurationMs(starts[0], step) ?? undefined;
      }
      if (!object(step) || typeof step.sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(step.sourceSha256) ||
          typeof step.sourceOffset !== 'number' || !Number.isSafeInteger(step.sourceOffset) || step.sourceOffset < 0 ||
          step.sourcePath !== `sources/${step.sourceSha256}.yaml`) continue;
      // The replay's source snapshot lives with its evidence, even if a saved copy was edited later.
      const source = await localFile(root, step.sourcePath);
      if (!source) continue;
      const yaml = await boundedRead(source, 4 * 1024 * 1024);
      if (replayFileHash(yaml) !== step.sourceSha256 || step.sourceOffset >= yaml.toString('utf8').length) continue;
      const line = yaml.toString('utf8').slice(0, step.sourceOffset).split(/\r\n?|\n/).length;
      const label = step.outcome === 'Failed' ? '跳到失败 YAML' : '跳到执行 YAML';
      links.unshift({ label: `${label}（第 ${line} 行）`, file: source, offset: step.sourceOffset, sha256: step.sourceSha256 });
      if (evidence.some(e => object(e) && e.kind === 'hierarchy' && e.phase === 'before')) {
        const layouts = await import(pathToFileURL(path.resolve(__dirname, '../evidence-report/scripts/step-layout.mjs')).href);
        details.layout = await layouts.recordedLayout(entries[0], step, line, details.elapsedMs, result, async (relative: string, _hash: string, limit: number) => {
          const file = await localFile(root, relative);
          return file ? boundedRead(file, limit).catch(() => undefined) : undefined;
        }).catch(() => ({ incomplete: true }));
      }
      if (review && step.outcome === 'Failed') {
        details.scene = await failureScene(result, index.entries, events, step, yaml.toString('utf8'), async (relative, hash) => {
          const file = await localFile(root, relative);
          if (!file) return;
          const bytes = await boundedRead(file, 4 * 1024 * 1024);
          if (replayFileHash(bytes) === hash) return bytes;
        }).catch(() => undefined);
      }
      break;
    }
    const channels = links.filter(link => path.basename(link.file) === `transport-${target}.log`);
    if (channels.length) {
      const [channel] = channels;
      const bytes = await boundedRead(channel.file, diagnostics.transportLimit).catch(() => undefined);
      const verified = channels.every(link => link.file === channel.file && link.sha256 === channel.sha256) &&
        bytes && replayFileHash(bytes) === channel.sha256;
      details.transportNotes = verified
        ? diagnostics.transportNotes(diagnostics.summarizeTransport(bytes.toString('utf8'), sequence))
        : ['通道日志无法核验。请检查文件和索引，重跑前先核对设备状态。'];
    }
  } catch { /* Keep the console and any independently resolved evidence on partial output. */ }
  return details;
}

async function faultEvidence(root: string, result: Record<string, unknown>, items: unknown[], stepId: string | undefined, includeFlow: boolean) {
  const summaries: string[] = [];
  const links: ReplayEvidenceLink[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!object(item) || item.state !== 'available' || item.kind !== 'log' || typeof item.path !== 'string' ||
        path.posix.basename(item.path) !== 'harmonyos-faults.json' || seen.has(item.path) ||
        typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) continue;
    seen.add(item.path);
    try {
      const file = await localFile(root, item.path);
      if (!file) continue;
      const bytes = await boundedRead(file, 4 * 1024 * 1024);
      if (replayFileHash(bytes) !== item.sha256) continue;
      const report: unknown = JSON.parse(bytes.toString('utf8'));
      if (!object(report) || report.protocol !== 'maestro.harmonyos.fault-report' || report.schemaVersion !== 1 ||
          report.runId !== result.runId || report.attemptId !== result.attemptId ||
          typeof report.appId !== 'string' || typeof report.flowPath !== 'string' || !Array.isArray(report.events)) continue;
      const flowName = report.flowPath.split(/[\\/]/).at(-1);
      const label = `${flowName} · ${report.appId}`;
      const group = [];
      if (report.state === 'complete') {
        for (const fault of report.events) {
          if (!object(fault) || typeof fault.event !== 'string' || typeof fault.reason !== 'string') continue;
          const association = typeof stepId === 'string' && fault.stepId === stepId ? '步骤执行期间' :
            includeFlow && fault.stepId === null ? 'Flow 期间，步骤未确认' :
            includeFlow ? 'Flow 期间，见报告中的步骤' : undefined;
          if (association) group.push(`${association} · ${fault.event}${fault.reason ? ' · ' + fault.reason.split(/\r?\n/, 1)[0].slice(0, 300) : ''}`);
        }
        if (includeFlow && report.events.length === 0) group.push('系统故障查询完成，未返回对应事件');
      } else if (includeFlow && (report.state === 'timedOut' || report.state === 'unavailable')) {
        group.push(report.state === 'timedOut' ? '系统故障查询超时' : '系统故障信息不可用');
      }
      if (group.length) {
        summaries.push(...group.map(message => `${label} · ${message}`));
        links.push({ label: `系统故障报告 · ${label}`, file, sha256: item.sha256 });
      }
    } catch { /* Fault details can be unavailable while the step evidence remains usable. */ }
  }
  return { summaries, links };
}

export async function evidenceImage(link: ReplayEvidenceLink): Promise<{ label: string; image: string } | undefined> {
  const bytes = await boundedRead(link.file, 4 * 1024 * 1024);
  if (!link.sha256 || replayFileHash(bytes) !== link.sha256) return;
  const prefix = bytes.subarray(0, 8).toString('hex');
  const mime = prefix === '89504e470d0a1a0a' ? 'png' : prefix.startsWith('ffd8ff') ? 'jpeg' : undefined;
  if (mime && (!link.comparison || mime === 'png')) return { label: link.label, image: `data:image/${mime};base64,${bytes.toString('base64')}` };
}

// A retry or a second Flow can produce identical basenames in another directory.
export async function stepImages(links: ReplayEvidenceLink[], layout?: TraceLayout) {
  const preview = (link?: ReplayEvidenceLink) => link && evidenceImage(link).catch(() => undefined);
  // Older runs may contain just the original rectangle overlay, without the compared inputs.
  const hasInputs = links.some(link => link.comparison?.role === 'expected' || link.comparison?.role === 'actual');
  const frame = (phase: ReplayEvidenceLink['screenshotPhase']) =>
    links.find(link => link.screenshotPhase === phase && !link.comparison && path.basename(path.dirname(link.file)) === 'screenshots') ??
    links.find(link => link.screenshotPhase === phase && !link.comparison);
  const before = frame('before');
  const after = frame('failure') ?? frame('after') ?? (!hasInputs ? links.find(link => link.comparison?.role === 'diff') : undefined);
  const images = (await Promise.all([before,after].map(async (link,i) => {
    const item = await preview(link);
    if (!item) return;
    const side = i === 0 ? 'before' : 'after';
    return link?.sha256 && link.sha256 === layout?.[side]?.imageHash && !link.comparison ? { ...item, side } : item;
  }))).filter(Boolean);
  if (!hasInputs) return { images };
  type Group = { expected?: ReplayEvidenceLink; actual?: ReplayEvidenceLink; diff?: ReplayEvidenceLink; duplicate?: boolean };
  const groups = new Map<string, Group>();
  for (const link of links) {
    if (!link.comparison) continue;
    const { stem, role } = link.comparison;
    const group = groups.get(stem) ?? {};
    if (group[role]) group.duplicate = true;
    group[role] = link;
    groups.set(stem, group);
  }
  const pairs = [...groups.values()].filter(group => !group.duplicate && group.expected && group.actual);
  const unavailable = '对比图缺失、无法核验或超过 4 MiB，请在“打开本轮产物”中查看原始文件。';
  if (pairs.length !== 1) return { images, note: unavailable };
  const pair = pairs[0];
  const [expected, actual, diff] = await Promise.all([preview(pair.expected), preview(pair.actual), preview(pair.diff)]);
  if (!expected || !actual) return { images, note: unavailable };
  return { images, comparison: diff ? [expected, actual, diff] : [expected, actual],
    note: diff ? '差异图中的白色像素表示实际图与基准图的差异超出容差。' : pair.diff ? unavailable : undefined };
}
