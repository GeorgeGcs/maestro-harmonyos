import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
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
      if (!uuid.test(entry.stepId) || entries.has(entry.stepId)) throw new Error('Invalid or duplicate step identity.');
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
  const stepEvents = new Map();
  for (const [name, sha256] of traces) {
    const [header, ...lines] = (await read(name, sha256)).toString('utf8').trimEnd().split('\n');
    const trace = JSON.parse(header);
    if (trace.protocol !== 'maestro.harmonyos.retry-trace' || ![1, 2].includes(trace.schemaVersion) || trace.event !== 'traceStarted' ||
        trace.runId !== result.runId || trace.attemptId !== result.attemptId || !uuid.test(trace.flowExecutionId)) {
      throw new Error('Expected a supported v1 or v2 step trace for this attempt.');
    }
    for (const line of lines) {
      const event = JSON.parse(line);
      if (!entries.has(event.stepId) || !['stepFinished', 'stepInterrupted'].includes(event.event)) continue;
      if (event.flowExecutionId !== trace.flowExecutionId || stepEvents.has(event.stepId)) throw new Error('Ambiguous step trace.');
      stepEvents.set(event.stepId, event);
    }
  }

  async function screenshot(item, role) {
    const label = comparisonLabels[role];
    const caption = label ?? (item.phase === 'failure' ? '步骤截图（失败时）' : item.phase ?? path.posix.basename(item.path));
    append(`<figure><figcaption>${escape(caption)}</figcaption>
      <img loading="lazy" alt="${label ?? '步骤截图'}" src="data:`);
    const bytes = await read(item.path, item.sha256, Math.floor(remaining / 4) * 3);
    const mime = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png'
      : bytes.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : null;
    if (!mime) throw new Error('Unexpected screenshot format.');
    append(`${mime};base64,`);
    if (4 * Math.ceil(bytes.length / 3) > remaining) throw new Error('Report size limit exceeded.');
    append(bytes.toString('base64'));
    append('"></figure>');
  }

  async function section(entry, position) {
    const event = stepEvents.get(entry.stepId);
    let source = '';
    if (entry.source != null) {
      const { sha256: sourceHash } = stepSourceReference(entry.source, result.flow);
      if (entry.source.flow === 'flow.yaml' && manifestRefs.get('flow.yaml') !== sourceHash)
        throw new Error('Recorder flow.yaml does not match the registered run and manifest.');
      const yaml = (await read(entry.source.flow, sourceHash)).toString('utf8');
      const offset = event?.sourceOffset;
      if (event?.sourcePath === entry.source.flow && event.sourceSha256 === sourceHash &&
          Number.isSafeInteger(offset) && offset >= 0 && offset < yaml.length) {
        const line = yaml.slice(0, offset).split(/\r\n?|\n/).length;
        const lines = yaml.split(/\r\n?|\n/);
        const start = Math.max(0, line - 3);
        source = `<h3>YAML 第 ${line} 行</h3><pre>${lines.slice(start, line + 2)
          .map((text, i) => escape(`${start + i + 1 === line ? '>' : ' '} ${start + i + 1}  ${text}`)).join('\n')}</pre>`;
      } else {
        source = '<p>已核对源码快照，未取得可定位的行号。</p>';
      }
    }
    const retry = Array.isArray(event?.retryContext) ? event.retryContext.map(frame => frame?.tryNo)
      .filter(attempt => Number.isSafeInteger(attempt) && attempt >= 1) : [];
    const identity = entry.stepId ?? `flow-${position}`;
    const isFailure = entry.status === 'failed' || entry.stepId === result.failedStepId && entry.stepId !== null;
    const title = [event?.executionSequence != null ? `#${event.executionSequence}` : null,
      entry.source?.commandName ?? event?.commandName ?? (entry.stepId ? '步骤' : 'Flow 产物'),
      retry.length ? `尝试 ${retry.join(' / ')}` : null, entry.stepId ? entry.status : null].filter(Boolean).join(' · ');
    const waits = Array.isArray(event?.elementWaits) ? event.elementWaits.slice(0, 2).filter(wait =>
      ['visible', 'notVisible'].includes(wait?.condition) && Number.isSafeInteger(wait.elapsedMs) &&
      Number.isSafeInteger(wait.budgetMs) && typeof wait.satisfied === 'boolean') : [];
    const waitDetails = waits.map(wait => `<p>等待${wait.condition === 'visible' ? '可见' : '不可见'} ·
      ${wait.satisfied ? '满足条件' : '未满足条件'} · 耗时 ${wait.elapsedMs} ms / 预算 ${wait.budgetMs} ms</p>`).join('');
    // A fragment inside the detail body makes the browser reopen a collapsed failure on navigation.
    append(`<details class="step"${isFailure ? ' open' : ''}><summary>${escape(title)}</summary>
      <p id="${identity}" class="id">${escape(entry.stepId)}</p><p>${escape(entry.error?.message)}</p>
      ${waitDetails}${source}<div class="attachments">`);
    // Index entries carry the step identity across retries. Group only within one
    // entry and one full path stem, never by a shared YAML line or file basename.
    const comparisons = new Map(), attachments = [], shown = new Map();
    for (const item of entry.evidence) {
      if (item.kind !== 'screenshot' && item.kind !== 'log') continue;
      if (item.state !== 'available') {
        attachments.push(item);
        continue;
      }
      const name = path.posix.basename(item.path);
      if (name === 'retry-trace.jsonl') continue;
      const previous = shown.get(item.path);
      if (previous) {
        if (previous.sha256 !== item.sha256 || previous.kind !== item.kind) throw new Error('Conflicting step attachment references.');
        continue;
      }
      shown.set(item.path, item);
      const match = isFailure && entry.stepId && item.kind === 'screenshot' && item.phase === 'failure' && comparisonImage.exec(item.path);
      if (!match) { attachments.push(item); continue; }
      const role = match[1], stem = item.path.slice(0, -`-${role}.png`.length);
      if (!comparisons.has(stem)) comparisons.set(stem, new Map());
      comparisons.get(stem).set(role, item);
    }
    let number = 0;
    for (const group of comparisons.values()) {
      append(`<section class="comparison"><h3>截图比对${comparisons.size > 1 ? ' ' + (++number) : ''}</h3><div>`);
      for (const role of Object.keys(comparisonLabels)) {
        if (group.has(role)) await screenshot(group.get(role), role);
      }
      append('</div></section>');
    }
    for (const item of attachments) {
      if (item.state !== 'available') {
        append(`<p>${escape(item.kind)} · ${escape(item.phase)} · ${escape(item.state)}</p>`);
        continue;
      }
      const name = path.posix.basename(item.path);
      if (item.kind === 'screenshot') await screenshot(item);
      else if (/\.(?:log|txt)$/.test(name) || name === 'harmonyos-faults.json') {
        const bytes = await read(item.path, item.sha256);
        if (entry.stepId && name === `transport-${entry.stepId}.log`) {
          const tail = bytes.subarray(-8192).toString('utf8');
          const uncertain = /\breceipt=unknown\b/.test(tail);
          append(`<details${uncertain ? ' open' : ''}><summary>步骤通道日志 · RPC / HDC${uncertain ? ' · 设备执行结果未知，请核对后再重试' : ''}</summary><pre>${escape(tail)}</pre></details>`);
        } else {
          append(`<details><summary>${escape(name)}（末尾）</summary><pre>${escape(bytes.subarray(-6000))}</pre></details>`);
        }
      }
    }
    append('</div></details>');
  }
  append(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'">
  <title>Maestro HarmonyOS 运行证据</title><style>
  body{font:16px system-ui,sans-serif;background:#f6f8fb;color:#192536;margin:32px auto;padding:0 20px;max-width:1100px}
  header,.step{background:white;border:1px solid #dce2eb;border-radius:9px;margin:0 0 14px;padding:16px}
  h1,h2{margin:0 0 12px} summary{cursor:pointer;font-weight:600;overflow-wrap:anywhere} .id{color:#526175;overflow-wrap:anywhere}
  .step>.id{scroll-margin-top:4em}.state{display:flex;gap:24px;flex-wrap:wrap} pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef2f7;padding:12px}
  img{max-width:100%;max-height:480px} figure{display:inline-block;vertical-align:top;margin:0 16px 16px 0}
  .comparison{margin:18px 0}.comparison h3{margin:0 0 10px}
  .comparison>div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:12px}
  .comparison figure{margin:0;padding:10px;background:#f6f8fb;border:1px solid #dce2eb;border-radius:8px;text-align:center}
  .comparison figcaption{font-weight:600;margin-bottom:8px}.comparison img{display:block;margin:auto}
  .attachments details{margin:10px 0} a{color:#a62335}</style>
  <header><h1>Maestro HarmonyOS 运行证据</h1>
  <div class="state"><p>执行结果 <strong>${escape(result.status)}</strong></p>
  <p>设备清理 <strong>${escape(result.cleanup.state)}</strong></p></div>`);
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
  <main><h2>步骤与证据</h2>`);
  for (const [position, entry] of index.entries.entries()) await section(entry, position);
  if (!index.entries.length) append('<p>本次运行没有步骤证据。</p>');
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
  if (!attempt || !destination || !/\.(?:html|zip)$/i.test(destination)) {
    throw new Error('Choose an attempt and a new output ending in .html or .zip.');
  }
  const output = path.resolve(destination);
  // Check the zip tooling before building the report so a missing pwsh fails fast
  // instead of after the whole attempt has been read and validated.
  if (output.toLowerCase().endsWith('.zip')) await verifyZip();
  const html = await buildEvidenceReport(attempt);
  const folder = await fs.mkdtemp(path.join(path.dirname(output), '.maestro-run-report-'));
  try {
    const content = path.join(folder, 'content');
    await fs.mkdir(content);
    const page = path.join(content, 'index.html');
    await fs.writeFile(page, html, { flag: 'wx' });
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
  if (values.help) return console.log('Usage: node scripts/export-run-evidence.mjs --attempt <runs/runId/attemptId> --output <report.html|report.zip>');
  console.log(await exportRunEvidence(values.attempt, values.output));
}

if (isMain(import.meta)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
