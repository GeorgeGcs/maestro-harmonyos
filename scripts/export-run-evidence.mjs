import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stepDurationMs, summarizeTransport, transportLimit, transportNotes } from './step-diagnostics.mjs';
import { isMain } from './is-main.mjs';
import { recordedLayout } from './step-layout.mjs';
import { parseArgs, promisify } from 'node:util';
import { validateDocument } from '../examples/agent-client/client.mjs';
import { confinedFile, isTerminalStatus, stepSourceReference } from '../examples/agent-client/evidence.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{64}$/;
const maxFile = 16 * 1024 * 1024;
const maxReport = 64 * 1024 * 1024;
const comparisonImage = /(?:^|\/)assert-screenshot\/step-\d{3,}-assertScreenshot(?:-[^/]+)?-(expected|actual|diff)\.png$/;
const comparisonLabels = { expected: '基准图', actual: '实际图', diff: '差异图' };
const packScript = fileURLToPath(new URL('./agent-bundle-zip.ps1', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const escapeChars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const exec = promisify(execFile);
const commands = new Set(createRequire(import.meta.url)('../packages/vscode/src/flow-command-schema.json').commands.map(entry => entry.name));

export async function verifyZipTooling(execTool = exec) {
  try {
    const { stdout } = await execTool('pwsh', ['-NoProfile', '-NonInteractive',
      '-Command', '$PSVersionTable.PSVersion.Major'], { windowsHide: true, timeout: 10_000 });
    const major = Number(stdout.trim());
    if (!Number.isInteger(major) || major < 7) {
      throw new Error(`PowerShell ${stdout.trim() || 'unknown'} is not PowerShell 7+.`);
    }
  } catch (error) {
    const reason = error.code === 'ENOENT' ? 'PowerShell 7+ (pwsh) is not installed'
      : error.code === 'ENOTDIR' ? 'pwsh is not runnable from this shell'
      : `PowerShell check failed: ${error.message}`;
    throw Object.assign(new Error(
      `${reason} ZIP export needs PowerShell 7+ and the agent-bundle-zip.ps1 packer; ` +
      'install PowerShell 7+ or export the report as .html instead.'), {
      code: 'ZIP_TOOLING_UNAVAILABLE', cause: error });
  }
}

async function prepareEvidence(attempt) {
  const root = path.resolve(attempt);
  const manifest = JSON.parse(await confinedFile(root, 'agent-manifest.json', maxFile));
  if (manifest.schemaVersion !== 1 || !uuid.test(manifest.runId) || !uuid.test(manifest.attemptId) ||
      manifest.attemptId !== path.basename(root) || manifest.runId !== path.basename(path.dirname(root)) ||
      !Array.isArray(manifest.files) || manifest.files.length > 16384) throw new Error('Invalid attempt manifest or directory identity.');
  const manifestRefs = new Map();
  for (const { path: name, sha256 } of manifest.files) {
    if (typeof name !== 'string' || !sha.test(sha256) || manifestRefs.has(name)) throw new Error('Invalid manifest reference.');
    manifestRefs.set(name, sha256);
  }

  const inputs = new Map();
  let budget = maxReport;
  async function read(name, sha256, renderLimit = maxFile) {
    if (!sha.test(sha256)) throw new Error(`Missing SHA-256: ${name}`);
    const previous = inputs.get(name);
    if (previous) {
      if (previous.sha256 !== sha256) throw new Error(`Conflicting SHA-256: ${name}`);
      if (previous.bytes.length > renderLimit) throw new Error('Report size limit exceeded.');
      return previous.bytes;
    }
    if (inputs.size >= 1024) throw new Error('Report file limit exceeded.');
    const bytes = await confinedFile(root, name, Math.min(maxFile, budget, renderLimit));
    if (hash(bytes) !== sha256) throw new Error(`Evidence hash differs: ${name}`);
    inputs.set(name, { sha256, bytes });
    budget -= bytes.length;
    return bytes;
  }
  const document = async (name, kind) => validateDocument(
    JSON.parse(await read(name, manifestRefs.get(name))), kind, [1]).data;
  const result = await document('result.json', 'runResult');
  const index = await document(result.artifacts?.evidenceIndexPath, 'evidenceIndex');
  for (const record of [result, index]) {
    if (record.runId !== manifest.runId || record.attemptId !== manifest.attemptId) throw new Error('Evidence is from another attempt.');
  }
  if (!isTerminalStatus(result.status) ||
      !['not_started', 'in_progress', 'complete', 'failed', 'unknown'].includes(result.cleanup?.state) ||
      !Array.isArray(result.cleanup.errors) || !Array.isArray(index.entries) || index.entries.length > 4096) {
    throw new Error('Expected a terminal run result with cleanup and step evidence.');
  }

  const entries = new Map();
  const traces = new Map();
  for (const entry of index.entries) {
    if (!Array.isArray(entry.evidence) || entry.evidence.length > 128) throw new Error('Invalid step evidence.');
    if (entry.stepId !== null) {
      if (typeof entry.stepId !== 'string' || !uuid.test(entry.stepId) || entries.has(entry.stepId)) throw new Error('Invalid or duplicate step identity.');
      entries.set(entry.stepId, entry);
    }
    for (const item of entry.evidence) {
      if (item.state !== 'available' || item.kind !== 'log' || typeof item.path !== 'string' ||
          path.posix.basename(item.path) !== 'retry-trace.jsonl') continue;
      const previous = traces.get(item.path);
      if (previous && previous !== item.sha256) throw new Error('Conflicting step trace references.');
      traces.set(item.path, item.sha256);
    }
  }
  if (result.failedStepId !== null && !entries.has(result.failedStepId)) throw new Error('Missing reported failure step.');
  const stepEvents = new Map(), durations = new Map(), roots = new Map();
  for (const [name, sha256] of traces) {
    const [header, ...lines] = (await read(name, sha256)).toString('utf8').trimEnd().split('\n');
    const trace = JSON.parse(header);
    if (trace.protocol !== 'maestro.harmonyos.retry-trace' || ![1, 2].includes(trace.schemaVersion) || trace.event !== 'traceStarted' ||
        trace.runId !== result.runId || trace.attemptId !== result.attemptId || !uuid.test(trace.flowExecutionId)) {
      throw new Error('Expected a supported v1 or v2 step trace for this attempt.');
    }
    if (roots.has(trace.flowExecutionId)) throw new Error('Ambiguous Flow execution identity.');
    const root = { file: trace.flowPath, sha256: trace.flowSha256, complete: lines.length > 0, steps: [] };
    roots.set(trace.flowExecutionId, root);
    const starts = new Map(), sequences = new Set();
    for (const [position, line] of lines.entries()) {
      const event = JSON.parse(line);
      root.complete &&= event.flowExecutionId === trace.flowExecutionId && event.sequence === position;
      if (event.event === 'traceStarted' || event.event === 'traceCompleted' && position !== lines.length - 1) {
        root.complete = false;
      }
      if (position === lines.length - 1) {
        root.complete &&= event.event === 'traceCompleted' && event.expectedEventCount === lines.length;
      }
      if (event.event === 'stepStarted' || event.event === 'stepFinished' || event.event === 'stepInterrupted') {
        root.complete &&= entries.has(event.stepId);
      }
      if (!entries.has(event.stepId)) continue;
      if (event.event === 'stepStarted') {
        root.complete &&= !sequences.has(event.executionSequence) && !starts.has(event.stepId);
        sequences.add(event.executionSequence);
        starts.set(event.stepId, starts.has(event.stepId) ? null : event);
        continue;
      }
      if (!['stepFinished', 'stepInterrupted'].includes(event.event)) continue;
      if (event.flowExecutionId !== trace.flowExecutionId || stepEvents.has(event.stepId)) throw new Error('Ambiguous step trace.');
      stepEvents.set(event.stepId, event);
      durations.set(event.stepId, stepDurationMs(starts.get(event.stepId), event));
      const startRetry = starts.get(event.stepId)?.retryContext;
      root.complete &&= durations.get(event.stepId) !== null && Array.isArray(event.retryContext) &&
        (startRetry === undefined || (Array.isArray(startRetry) && startRetry.length === event.retryContext.length &&
          startRetry.every((frame, i) => frame?.tryNo === event.retryContext[i]?.tryNo))) &&
        event.retryContext.length <= 32 && event.retryContext.every(f => Number.isSafeInteger(f?.tryNo) && f.tryNo > 0);
      root.steps.push({ id: event.stepId, start: starts.get(event.stepId)?.elapsedNanos, end: event.elapsedNanos });
    }
    root.complete &&= root.steps.length > 0 && root.steps.length === starts.size;
  }

  // Build a single validated inventory. Neither format has a faster path that
  // trusts a result, a log or an image without checking its recorded digest.
  const sections = [];
  for (const [position, entry] of index.entries.entries()) {
    const event = stepEvents.get(entry.stepId);
    const sequence = Number.isSafeInteger(event?.executionSequence) && event.executionSequence >= 0
      ? event.executionSequence : null;
    const failed = entry.status === 'failed' || (entry.stepId !== null && entry.stepId === result.failedStepId);
    const knownStatus = isTerminalStatus(entry.status) || entry.status === 'skipped';
    const status = failed ? 'failed' : knownStatus ? entry.status : 'unknown';
    const retry = Array.isArray(event?.retryContext) ? event.retryContext.map(frame => frame?.tryNo)
      .filter(n => Number.isSafeInteger(n) && n >= 1).slice(0, 32) : [];
    const waits = Array.isArray(event?.elementWaits) ? event.elementWaits.slice(0, 2).filter(wait =>
      ['visible', 'notVisible'].includes(wait?.condition) && Number.isSafeInteger(wait.elapsedMs) && wait.elapsedMs >= 0 &&
      Number.isSafeInteger(wait.budgetMs) && wait.budgetMs >= 0 && typeof wait.satisfied === 'boolean') : [];
    let yamlBytes, sourceHash;
    if (entry.source != null) {
      sourceHash = stepSourceReference(entry.source, result.flow).sha256;
      if (entry.source.flow === 'flow.yaml' && manifestRefs.get('flow.yaml') !== sourceHash)
        throw new Error('Recorder flow.yaml does not match the registered run and manifest.');
      yamlBytes = await read(entry.source.flow, sourceHash);
    }
    const comparisons = new Map(), attachments = [], shown = new Map();
    let transport = null, channelPath;
    for (const item of entry.evidence) {
      if (item.kind !== 'screenshot' && item.kind !== 'log') continue;
      if (item.state !== 'available') { attachments.push(item); continue; }
      const name = path.posix.basename(item.path);
      if (item.kind === 'log' && name === 'retry-trace.jsonl') continue;
      const previous = shown.get(item.path);
      if (previous) {
        if (previous.sha256 !== item.sha256 || previous.kind !== item.kind) throw new Error('Conflicting step attachment references.');
        continue;
      }
      shown.set(item.path, item);
      if (item.kind === 'screenshot') {
        screenshotMime(await read(item.path, item.sha256));
      } else if (/\.(?:log|txt)$/.test(name) || name === 'harmonyos-faults.json') {
        const bytes = await read(item.path, item.sha256);
        if (entry.stepId && name === `transport-${entry.stepId}.log`) {
          if (channelPath) throw new Error('Ambiguous step transport evidence.');
          channelPath = item.path;
          transport = summarizeTransport(bytes.length <= transportLimit ? bytes.toString('utf8') : '', sequence);
        }
      }
      // A retry can produce another image with the same basename.
      const match = failed && entry.stepId && item.kind === 'screenshot' && item.phase === 'failure' && comparisonImage.exec(item.path);
      if (!match) { attachments.push(item); continue; }
      const role = match[1], stem = item.path.slice(0, -`-${role}.png`.length);
      if (!comparisons.has(stem)) comparisons.set(stem, new Map());
      comparisons.get(stem).set(role, item);
    }
    const step = {
      stepId: entry.stepId, sequence, status, retry, elapsedMs: durations.get(entry.stepId) ?? null,
      waitUnsatisfied: waits.some(wait => !wait.satisfied), comparisons: comparisons.size, transport,
    };
    sections.push({ entry, position, event, step, waits, sourceHash, yamlBytes, comparisons, attachments, channelPath });
  }
  locateSources(sections);
  const steps = sections.filter(section => section.entry.stepId).map(section => section.step);
  return { result, sections, read, roots, summary: runSummary(result, steps) };
}

// Offsets are UTF-16 indices into the archived source. Walk each unique file
// once, including when a loop or a retry executes the same line many times.
function locateSources(sections) {
  const groups = new Map();
  for (const section of sections) {
    const { entry, event, sourceHash, yamlBytes, step } = section;
    step.command = null;
    step.line = null;
    if (!yamlBytes || !event || event.sourcePath !== entry.source.flow || event.sourceSha256 !== sourceHash ||
        !Number.isSafeInteger(event.sourceOffset) || event.sourceOffset < 0) continue;
    if (!groups.has(yamlBytes)) groups.set(yamlBytes, []);
    groups.get(yamlBytes).push(section);
  }
  for (const [bytes, uses] of groups) {
    const yaml = bytes.toString('utf8');
    const newline = /\r\n?|\n/g;
    const lineStarts = [0];
    let line = 1, next = newline.exec(yaml), excerpt;
    for (const section of uses.sort((a, b) => a.event.sourceOffset - b.event.sourceOffset)) {
      const offset = section.event.sourceOffset;
      if (offset >= yaml.length) break;
      while (next && next.index < offset) {
        line++;
        lineStarts.push(newline.lastIndex);
        if (lineStarts.length > 3) lineStarts.shift();
        next = newline.exec(yaml);
        excerpt = undefined;
      }
      section.step.line = line;
      // Keep two context lines on each side. A source with many short lines
      // should not allocate a full split array for every reference.
      excerpt ??= yaml.slice(lineStarts[0]).split(/\r\n?|\n/, lineStarts.length + 2);
      section.excerpt = excerpt;
      // Only schema command names may leave the source in the JSON file.
      const key = /^(?:-\s*)?([a-zA-Z][\w-]*)\s*(?=:|$)/.exec(yaml.slice(offset, Math.min(next?.index ?? yaml.length, offset + 96)))?.[1];
      if (commands.has(key)) section.step.command = key;
    }
  }
}

function screenshotMime(bytes) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  throw new Error('Unexpected screenshot format.');
}

// Match VS Code's step labels without changing the zero-based trace or JSON fields.
function stepNumber(step) {
  return step.sequence === null ? '' : `#${step.sequence + 1}`;
}

function unconfirmed(step) {
  const t = step.transport;
  return !!t && (!t.available || t.unknown > 0 || t.missing > 0);
}

function runSummary(result, steps) {
  // Missing events must not reorder legacy reports. For complete traces use
  // execution order, since nested commands may finish before their parents.
  const sequences = new Set(steps.map(step => step.sequence));
  if (!sequences.has(null) && sequences.size === steps.length) steps.sort((a, b) => a.sequence - b.sequence);
  const timed = steps.filter(step => step.elapsedMs !== null).sort((a, b) => b.elapsedMs - a.elapsedMs);
  const channels = steps.flatMap(step => step.transport?.available ? [step.transport] : []);
  const totals = {
    steps: steps.length, timed: timed.length, failed: steps.filter(step => step.status === 'failed').length,
    unconfirmed: steps.filter(unconfirmed).length, visual: steps.filter(step => step.comparisons).length,
    transport: channels.length, incomplete: steps.filter(step => step.transport?.incomplete).length,
  };
  for (const key of ['rpcOk', 'rpcFailed', 'hdcOk', 'hdcFailed', 'fallbackOk', 'fallbackFailed',
    'requested', 'confirmed', 'rejected', 'unknown', 'missing', 'retryTaps']) {
    totals[key] = channels.length ? channels.reduce((sum, channel) => sum + channel[key], 0) : null;
  }
  // Do not spread result, entry, error or trace records. Those may contain
  // device IDs, arguments, filenames and free-form application data.
  return {
    schemaVersion: 1, kind: 'maestro.harmonyos.run-summary', runId: result.runId, attemptId: result.attemptId,
    status: result.status, cleanup: { state: result.cleanup.state, errorCount: result.cleanup.errors.length },
    failedStepId: result.failedStepId, firstFailedStepId: steps.find(step => step.status === 'failed')?.stepId ?? null,
    firstUnconfirmedStepId: steps.find(unconfirmed)?.stepId ?? null, slowestStepId: timed[0]?.stepId ?? null, totals, steps,
  };
}

export async function buildEvidenceSummary(attempt, { onTrace } = {}) {
  const { roots, summary } = await prepareEvidence(attempt);
  // Only the shard reader needs the original path to bind a trace to a frozen
  // top-level Flow. Never put that path or a raw trace in the portable summary.
  if (onTrace) for (const root of roots.values()) onTrace(root);
  return summary;
}

export async function buildEvidenceReport(attempt, { maxOutputBytes = maxReport } = {}) {
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0 || maxOutputBytes > maxReport) throw new Error('Invalid report size limit.');
  const parts = [];
  let remaining = maxOutputBytes;
  function append(text) {
    const bytes = Buffer.byteLength(text);
    if (bytes > remaining) throw new Error('Report size limit exceeded.');
    remaining -= bytes;
    parts.push(text);
  }
  function escape(value) {
    const text = String(value ?? '');
    let size = Buffer.byteLength(text);
    if (size > remaining) throw new Error('Report size limit exceeded.');
    for (const [token] of text.matchAll(/[&<>"']/g)) {
      size += escapeChars[token].length - 1;
      if (size > remaining) throw new Error('Report size limit exceeded.');
    }
    return text.replace(/[&<>"']/g, token => escapeChars[token]);
  }
  const { result, sections, read, summary } = await prepareEvidence(attempt);

  async function screenshot(item, role, frame) {
    const label = comparisonLabels[role];
    const caption = label ?? (item.phase === 'failure' ? '步骤截图（失败时）' : item.phase ?? path.posix.basename(item.path));
    if (frame) {
      const phase = { before: '操作前', after: '操作后', failure: '失败时' }[frame.phase];
      append(`<figure class="pair"><figcaption><strong>${phase}</strong> · 显示 ${frame.rows.length} / ${frame.count} 个控件 ·
        ${frame.changed} 项变化 · ${frame.ambiguous} 项无法配对 · 采集相差 ${Math.abs(frame.shotAt - frame.at)} ms</figcaption>
        <div class="inspect"><img loading="lazy" alt="${phase}截图" src="data:`);
    } else append(`<figure><figcaption>${escape(caption)}</figcaption>
      <img loading="lazy" alt="${label ?? '步骤截图'}" src="data:`);
    const bytes = await read(item.path, item.sha256, Math.floor(remaining / 4) * 3);
    const mime = screenshotMime(bytes);
    append(`${mime};base64,`);
    if (4 * Math.ceil(bytes.length / 3) > remaining) throw new Error('Report size limit exceeded.');
    append(bytes.toString('base64'));
    if (!frame) { append('"></figure>'); return; }
    append('"><ul aria-label="在截图上定位控件">');
    // The marker belongs to the focused row but is positioned against the
    // parent grid. A local copy works from file:// without running any script.
    const ratio = (n, total) => (100 * n / total).toFixed(4) + '%';
    for (const row of [...frame.rows].sort((a,b) => Number(!!b.changes.length) - Number(!!a.changes.length))) {
      const [left,top,right,bottom] = row.bounds;
      const label = [row.scope, row.id ?? row.type].filter(Boolean).join(' / ');
      const style = `left:${ratio(left, 2 * frame.width)};top:${ratio(top, frame.height)};` +
        `width:${ratio(right-left, 2 * frame.width)};height:${ratio(bottom-top, frame.height)}`;
      append(`<li tabindex="0">${escape(label)} <small>${escape(row.changes.join('、'))}</small><i aria-hidden="true" style="${style}"></i></li>`);
    }
    append('</ul></div></figure>');
  }

  function navigation() {
    const { steps, totals, firstFailedStepId, firstUnconfirmedStepId, slowestStepId } = summary;
    if (!steps.length) return;
    const byId = new Map(sections.map(item => [item.entry.stepId, item]));
    const jump = (id, label) => id ? `<a href="#${id}">${label}</a>` : '';
    const firstComparison = steps.find(step => step.comparisons);
    const firstFallback = steps.find(step => step.transport?.fallbackOk || step.transport?.fallbackFailed);
    const firstRpcFailure = steps.find(step => step.transport?.rpcFailed);
    const longest = byId.get(slowestStepId)?.step;
    const caution = firstUnconfirmedStepId ? '操作回执缺失、未知或记录无法核对。重跑前请先检查设备。' : '';
    append(`<nav id="steps" aria-label="步骤导航">
      <h2>步骤导航</h2>
      <p>共 ${totals.steps} 步，失败 ${totals.failed} 步。包含重试中的每次执行。</p>
      ${caution ? `<p class="channel caution">${caution}</p>` : ''}
      <div class="jumps">
      ${jump(firstUnconfirmedStepId, '核对设备动作')}
      ${jump(firstFailedStepId, '首次失败')}
      ${jump(firstComparison?.stepId, '查看截图比对')}
      ${jump(firstFallback?.stepId ?? firstRpcFailure?.stepId, firstFallback ? '取树回退' : 'RPC 读取失败')}
      ${jump(slowestStepId, `最慢步骤 · ${longest?.elapsedMs} ms`)}
      </div>`);
    if (totals.transport) {
      append(`<p>取树记录 · RPC 成功 ${totals.rpcOk} 次 / 失败 ${totals.rpcFailed} 次，HDC 成功 ${totals.hdcOk} 次 / 失败 ${totals.hdcFailed} 次。
        其中回退成功 ${totals.fallbackOk} 次，回退失败 ${totals.fallbackFailed} 次。</p>
        <p>设备操作 · 请求 ${totals.requested} 次，成功回执 ${totals.confirmed} 次，拒绝 ${totals.rejected} 次，未知 ${totals.unknown} 次，缺回执 ${totals.missing} 次。</p>`);
    }
    if (totals.incomplete) append(`<p>有 ${totals.incomplete} 步的通道记录不完整，统计仅覆盖可核对的记录。</p>`);
    append(`<p class="id">步骤从 1 开始编号，与 VS Code 一致。${totals.timed} 步有计时，空缺用 — 表示。父步骤可能包含子步骤的时间。</p>
      <details${steps.length <= 16 ? ' open' : ''}><summary>全部步骤（${steps.length}）</summary><ol class="timeline">`);
    for (const step of steps) {
      const { entry, event } = byId.get(step.stepId);
      const channel = step.transport;
      const alerts = [unconfirmed(step) ? '待核对' : '', channel?.rejected ? '命令失败' : '',
        channel?.fallbackOk ? '取树回退成功' : '', channel?.fallbackFailed ? '取树回退失败' : '',
        channel?.rpcFailed && !channel.fallbackOk && !channel.fallbackFailed ? 'RPC 失败' : '',
        channel?.retryTaps ? '点击重试' : '', step.waitUnsatisfied ? '等待未满足' : '', step.comparisons ? '截图比对' : ''].filter(Boolean);
      const ms = step.elapsedMs;
      const ratio = ms === null || !longest?.elapsedMs ? 0 : Math.round(100 * ms / longest.elapsedMs);
      const label = [stepNumber(step), step.command ?? entry.source?.commandName ?? event?.commandName ?? '步骤',
        step.line === null ? '' : `第 ${step.line} 行`,
        step.retry.length ? `尝试 ${step.retry.join(' / ')}` : ''].filter(Boolean).join(' · ');
      append(`<li><a href="#${step.stepId}" class="${step.status === 'failed' ? 'failed' : ''}">
        <span>${escape(label)}</span><span>${step.status}${alerts.length ? ' · ' + alerts.join(' · ') : ''}</span>
        <span class="latency" style="--ratio:${ratio}%">${ms === null ? '—' : ms + ' ms'}</span></a></li>`);
    }
    append('</ol></details></nav>');
  }

  async function section({ entry, position, event, step, waits, yamlBytes, excerpt, comparisons, attachments, channelPath }) {
    let source = '';
    if (yamlBytes) {
      if (step.line !== null) {
        const line = step.line;
        const start = Math.max(0, line - 3);
        source = `<h3>YAML 第 ${line} 行</h3><pre>${excerpt
          .map((text, i) => escape(`${start + i + 1 === line ? '>' : ' '} ${start + i + 1}  ${text}`)).join('\n')}</pre>`;
      } else {
        source = '<p>已核对源码快照，未取得可定位的行号。</p>';
      }
    }
    const { retry, transport, elapsedMs } = step;
    const identity = entry.stepId ?? `flow-${position}`;
    const isFailure = step.status === 'failed';
    const title = [stepNumber(step),
      entry.source?.commandName ?? event?.commandName ?? (entry.stepId ? '步骤' : 'Flow 产物'),
      retry.length ? `尝试 ${retry.join(' / ')}` : null, entry.stepId ? step.status : null,
      elapsedMs === null ? null : `${elapsedMs} ms`].filter(Boolean).join(' · ');
    const notes = transportNotes(transport);
    const diagnostics = notes.length ? `<ul class="channel${unconfirmed(step) ? ' caution' : ''}">${notes.map(note => `<li>${escape(note)}</li>`).join('')}</ul>` : '';
    const waitDetails = waits.map(wait => `<p>等待${wait.condition === 'visible' ? '可见' : '不可见'} ·
      ${wait.satisfied ? '满足条件' : '未满足条件'} · 耗时 ${wait.elapsedMs} ms / 预算 ${wait.budgetMs} ms</p>`).join('');
    // A fragment inside the detail body makes the browser reopen a collapsed failure on navigation.
    append(`<details class="step"${isFailure || unconfirmed(step) ? ' open' : ''}><summary>${escape(title)}</summary>
      <p id="${identity}" class="id">${escape(entry.stepId)}</p><p>${escape(entry.error?.message)}</p>
      ${diagnostics}${waitDetails}${source}<div class="attachments">`);
    let number = 0;
    for (const group of comparisons.values()) {
      append(`<section class="comparison"><h3>截图比对${comparisons.size > 1 ? ' ' + (++number) : ''}</h3><div>`);
      for (const role of Object.keys(comparisonLabels)) {
        if (group.has(role)) await screenshot(group.get(role), role);
      }
      append('</div></section>');
    }
    // Validate all bytes within the normal report budget. Large screenshots
    // stay exportable even when too large for an interactive overlay.
    const layout = await recordedLayout(entry, event, step.line, step.elapsedMs, result, (name, digest) => read(name, digest));
    const paired = new Set();
    if (layout) {
      append('<h3>步骤回看</h3><p>悬停或用 Tab 键选中控件，在对应截图上查看位置。只比较可唯一配对的 ID。截图与控件树分开采集。</p>');
      if (layout.incomplete) append('<p>部分画面或控件树缺失、尺寸不同或无法核对。缺少两份布局时不推断变化。</p>');
      append('<div class="trace">');
      for (const frame of [layout.before,layout.after]) {
        if (!frame?.imageHash) continue;
        const image = attachments.find(e=>e.kind === 'screenshot' && e.phase === frame.phase && e.sha256 === frame.imageHash &&
          e.path?.includes('/screenshots/'));
        if (image) { await screenshot(image, undefined, frame); paired.add(image); }
      }
      append('</div>');
    }
    for (const item of attachments) {
      if (paired.has(item)) continue;
      if (item.state !== 'available') {
        append(`<p>${escape(item.kind)} · ${escape(item.phase)} · ${escape(item.state)}</p>`);
        continue;
      }
      const name = path.posix.basename(item.path);
      if (item.kind === 'screenshot') await screenshot(item);
      else if (/\.(?:log|txt)$/.test(name) || name === 'harmonyos-faults.json') {
        const bytes = await read(item.path, item.sha256);
        if (item.path === channelPath) {
          const tail = bytes.subarray(-8192).toString('utf8');
          const uncertain = unconfirmed(step);
          append(`<details${uncertain ? ' open' : ''}><summary>步骤通道日志 · RPC / HDC${uncertain ? ' · 设备执行结果未知，请核对后再重试' : ''}</summary><pre>${escape(tail)}</pre></details>`);
        } else {
          append(`<details><summary>${escape(name)}（末尾）</summary><pre>${escape(bytes.subarray(-6000))}</pre></details>`);
        }
      }
    }
    append('</div>' + (entry.stepId ? '<a href="#steps">返回步骤导航</a>' : '') + '</details>');
  }
  append(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'">
  <title>Maestro HarmonyOS 运行证据</title><style>
  body{font:16px system-ui,sans-serif;background:#f6f8fb;color:#192536;margin:32px auto;padding:0 20px;max-width:1100px}
  header,.step,nav{background:white;border:1px solid #dce2eb;border-radius:9px;margin:0 0 14px;padding:16px}
  header{border-top:4px solid #27618e}header h1{font-size:1.55rem}header p{margin:8px 0}
  .state strong{display:inline-block;padding:2px 9px;border-radius:4px;background:#fff0dc;color:#874608}
  .state .passed strong,.state .complete strong{color:#126346;background:#e0f5ea}
  .state .failed strong,.state .blocked strong{color:#973045;background:#fee6e9}
  h1,h2{margin:0 0 12px} summary{cursor:pointer;font-weight:600;overflow-wrap:anywhere} .id{color:#526175;overflow-wrap:anywhere}
  .step>.id{scroll-margin-top:4em}.state{display:flex;gap:24px;flex-wrap:wrap} pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef2f7;padding:12px}
  img{max-width:100%;max-height:480px} figure{display:inline-block;vertical-align:top;margin:0 16px 16px 0}
  .comparison{margin:18px 0}.comparison h3{margin:0 0 10px}
  .comparison>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:12px}
  .comparison figure{margin:0;padding:10px;background:#f6f8fb;border:1px solid #dce2eb;border-radius:8px;text-align:center}
  .comparison figcaption{font-weight:600;margin-bottom:8px}.comparison img{display:block;margin:auto}
  .trace{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(410px,100%),1fr));gap:12px}
  .trace .pair{display:block;margin:0;background:#f1f5f9;min-width:0;padding:12px;border-radius:6px}
  .trace figcaption{font:14px/1.6 system-ui;margin-bottom:8px}
  .inspect{position:relative;display:grid;grid-template-columns:50% 50%;background:#fff}
  .inspect img{width:100%;height:auto;max-height:none;align-self:start}.inspect ul{min-width:0;contain:size;overflow:auto;padding:0;margin:0;list-style:none}
  .inspect li{font-size:13px;padding:7px;overflow-wrap:anywhere;border-bottom:1px solid #edf2f6}
  .inspect small{color:#07694d;font-weight:600}.inspect li i{position:absolute;display:none;box-sizing:border-box;outline:2px solid #086dea;background:#0073ff25;pointer-events:none}
  .inspect li:is(:focus,:hover){background:#dcebff}.inspect li:is(:focus,:hover) i{display:block}
  .attachments details{margin:10px 0} a{color:#15549c;text-underline-offset:3px}
  nav p{margin:10px 0} .channel{border-left:4px solid #397aa3;background:#eff7fc;padding:10px 12px 10px 28px;line-height:1.6}
  .caution{border-color:#b35e00;background:#fff5dc;color:#703d00}.step:has(:target),nav:target{outline:2px solid #2d699c}
  .jumps{display:flex;flex-wrap:wrap;gap:8px}.jumps a{padding:7px 11px;background:#eef4fa;border-radius:6px}
  .timeline{list-style:none;padding:0;margin:8px 0 0}.timeline a{display:grid;grid-template-columns:1.5fr 1fr minmax(115px,18%);gap:10px;align-items:center;
    border-top:1px solid #e3e9f0;padding:9px 5px;overflow-wrap:anywhere;color:inherit;text-decoration:none}
  .timeline a:hover,.timeline a:focus-visible{background:#f3f7fa}.timeline a span:first-child{text-decoration:underline;color:#15549c}
  .timeline .failed span:nth-child(2){color:#a62335;font-weight:600}
  .latency{font-variant-numeric:tabular-nums;text-align:right;padding:4px;background:linear-gradient(90deg,#daebf5 var(--ratio),transparent var(--ratio))}
  @media(max-width:620px){body{margin:12px auto;padding:0 10px}.timeline a{grid-template-columns:1fr auto}.timeline a span:first-child{grid-column:1/-1}}
  </style>
  <header><h1>Maestro HarmonyOS 运行证据</h1>
  <div class="state"><p class="${result.status}">执行结果 <strong>${escape(result.status)}</strong></p>
  <p class="${result.cleanup.state}">设备清理 <strong>${escape(result.cleanup.state)}</strong></p></div>`);
  if (result.cleanup.errors.length) {
    append('<h2>清理错误</h2><ul>');
    for (const error of result.cleanup.errors) {
      append(`<li><code>${escape(error.code)}</code> ${escape(error.message)}</li>`);
    }
    append('</ul>');
  }
  append(`<p class="id">运行 ${result.runId} · 尝试 ${result.attemptId}</p>
  <p>${escape(result.message ?? result.error?.message)}</p>
  ${result.failedStepId ? `<a href="#${result.failedStepId}">跳到报告的失败步骤</a>` : ''}
  <p>归档时的只读记录。分享前请核对 YAML 片段、日志和截图中的测试数据。</p></header>
  `);
  navigation();
  append('<main><h2>步骤与证据</h2>');
  for (const item of sections) await section(item);
  if (!sections.length) append('<p>本次运行没有步骤证据。</p>');
  append('</main></html>');
  return parts.join('');
}

async function publishReport(prepared, output) {
  try {
    await fs.link(prepared, output);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw Object.assign(new Error('A file already exists at the report path.', { cause: error }), { code: 'EEXIST' });
    }
    if (process.platform !== 'win32' || !process.env.SystemRoot ||
        !['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(error.code)) throw error;
    // Windows File.Move uses a same-volume rename and refuses to replace an existing destination.
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const move = 'try { [IO.File]::Move($env:MAESTRO_REPORT_STAGING, $env:MAESTRO_REPORT_OUTPUT) } ' +
      'catch { $cause = $_.Exception.GetBaseException(); ' +
      'if ($cause -is [IO.IOException] -and ($cause.HResult -band 0xffff) -in 80, 183) { exit 3 }; throw }';
    try {
      await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', move], {
        env: { ...process.env, MAESTRO_REPORT_STAGING: prepared, MAESTRO_REPORT_OUTPUT: output },
        windowsHide: true, timeout: 30_000,
      });
    } catch (moveError) {
      if (moveError.code === 3) {
        throw Object.assign(new Error('A file already exists at the report path.', { cause: moveError }), { code: 'EEXIST' });
      }
      throw moveError;
    }
  }
}

export async function exportRunEvidence(attempt, destination, verifyZip = verifyZipTooling) {
  if (!attempt || !destination || !/\.(?:html|zip|json)$/i.test(destination)) {
    throw new Error('Choose an attempt and a new output ending in .html, .zip or .json.');
  }
  const output = path.resolve(destination);
  // Check the zip tooling before building the report so a missing pwsh fails fast
  // instead of after the whole attempt has been read and validated.
  if (output.toLowerCase().endsWith('.zip')) await verifyZip();
  const json = output.toLowerCase().endsWith('.json');
  const report = json ? JSON.stringify(await buildEvidenceSummary(attempt), null, 2) + '\n' : await buildEvidenceReport(attempt);
  const folder = await fs.mkdtemp(path.join(path.dirname(output), '.maestro-run-report-'));
  try {
    const content = path.join(folder, 'content');
    await fs.mkdir(content);
    const page = path.join(content, json ? 'summary.json' : 'index.html');
    await fs.writeFile(page, report, { flag: 'wx' });
    let prepared = page;
    if (output.toLowerCase().endsWith('.zip')) {
      prepared = path.join(folder, 'report.zip');
      await promisify(execFile)('pwsh', ['-NoProfile', '-File', packScript, '-Mode', 'Pack', '-Archive', prepared,
        '-Directory', content], { windowsHide: true, timeout: 60_000 });
    }
    const file = await fs.open(prepared, 'r+');
    try { await file.sync(); } finally { await file.close(); }
    // The scratch file is on the destination volume. Publish it in one operation.
    await publishReport(prepared, output);
  } finally {
    // Delete only the fresh scratch tree allocated by mkdtemp above.
    await fs.rm(folder, { recursive: true, force: true });
  }
  return output;
}

async function main() {
  const { values } = parseArgs({ options: { attempt: { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) return console.log('Usage: node scripts/export-run-evidence.mjs --attempt <runs/runId/attemptId> --output <report.html|report.zip|summary.json>');
  console.log(await exportRunEvidence(values.attempt, values.output));
}

if (isMain(import.meta)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
