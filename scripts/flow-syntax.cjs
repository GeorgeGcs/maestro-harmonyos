'use strict';

// Shared by the VS Code extension and the headless JUnit exporter.
const path = require('node:path');
const fs = require('node:fs/promises');
const childProcess = require('node:child_process');

const key = file => process.platform === 'win32' ? file.toLowerCase() : file;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const string = (value, size = 32768) => typeof value === 'string' && value.length <= size && !value.includes('\0');
const position = value => Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff;

async function syntaxInputs(root, files) {
  if (!Array.isArray(files) || !files.length) throw new Error('请至少选择一个 YAML 文件。');
  const distinct = new Map();
  for (const name of files) {
    if (!string(name) || !/\.ya?ml$/i.test(name) || /[\r\n]/.test(name)) throw new Error('批量检查只接受 .yaml 或 .yml 文件。');
    const file = path.resolve(root, name);
    let real;
    try { real = await fs.realpath(file); }
    catch { real = file; } // The CLI reports unreadable arguments, including missing files.
    if (!distinct.has(key(real))) distinct.set(key(real), file);
    if (distinct.size > 200) throw new Error('每批最多检查 200 个入口，请分批选择。');
  }
  return [...distinct.values()];
}

function decodeSyntax({ stdout, code }, root, inputs) {
  const invalid = () => { throw new Error(`Maestro 语法检查结果不完整或与请求不符（退出码 ${code}）。请核对 CLI 版本和输入文件。`); };
  let report;
  try { report = JSON.parse(stdout); } catch { invalid(); }
  if (!record(report) || !Array.isArray(report.files) || !record(report.summary)) invalid();
  const { files, summary } = report;
  const paths = new Map();
  const direct = [];
  const resolve = name => {
    if (!string(name) || !name.trim()) invalid();
    return path.resolve(root, name);
  };
  let errors = 0, unread = 0;
  for (const item of files) {
    if (!record(item) || !Array.isArray(item.findings)) invalid();
    const file = resolve(item.path);
    const id = key(file);
    // 2.13 did not include the reference graph for a single input.
    const legacy = !inputs && files.length === 1 && item.referenced === undefined;
    if (paths.has(id) || (!legacy && typeof item.referenced !== 'boolean') ||
        (item.error !== null && (!string(item.error) || !item.error)) ||
        (!legacy && !item.referenced && !Array.isArray(item.affectedBy)) ||
        (item.referenced && item.affectedBy !== undefined)) invalid();
    if (item.error) {
      if (!inputs) throw new Error(`Maestro 语法检查器执行失败。${item.path} ${item.error}`);
      if (item.findings.length || item.affectedBy?.length) invalid();
      unread++;
    }
    const diagnostics = item.findings.map(issue => {
      if (!record(issue) || !position(issue.line) || !position(issue.column) ||
          !string(issue.code) || !issue.code || !string(issue.title) || !issue.title ||
          !string(issue.message, 1024 * 1024)) invalid();
      const { line, column, code, title, message } = issue;
      return { file, line, column, severity: 'error', code, message: message ? `${title}: ${message}` : title };
    });
    errors += diagnostics.length;
    const entry = { file, error: item.error, diagnostics, related: item.affectedBy ?? [] };
    paths.set(id, entry);
    if (!item.referenced) direct.push(entry);
  }
  const expected = inputs?.map(name => key(resolve(name)));
  if (direct.length !== (expected?.length ?? 1) || !direct.length ||
      (expected && (new Set(expected).size !== direct.length || expected.some(id => !paths.has(id))))) invalid();
  const linked = new Set();
  let failed = 0, total = 0;
  const entries = direct.map(({ file, error, diagnostics, related }) => {
    if (expected && !expected.includes(key(file))) invalid();
    const findings = diagnostics.slice();
    const seen = new Set();
    for (const name of related) {
      const id = key(resolve(name)), target = paths.get(id);
      if (id === key(file) || seen.has(id) || !target || (!target.error && !target.diagnostics.length)) invalid();
      seen.add(id);
      linked.add(id);
      if (target.error) throw new Error(`子 Flow 检查失败。${target.file} ${target.error}`);
      total += target.diagnostics.length;
      if (total > 100000) throw new Error('子 Flow 关联的问题过多，请分批检查。');
      for (const issue of target.diagnostics) findings.push(issue);
    }
    if (findings.length) failed++;
    return { file, error, diagnostics: findings };
  });
  // Each child must explain at least one requested input's failure.
  for (const entry of paths.values()) {
    if (!direct.includes(entry) && !linked.has(key(entry.file))) invalid();
  }
  if (summary.files !== entries.length || summary.filesWithErrors !== failed || summary.errors !== errors ||
      summary.filesNotRead !== unread || code !== (unread ? 2 : failed ? 1 : 0)) invalid();
  return { code, entries, summary };
}

// Older Windows JDKs can expand an unencodable filename as a '?' wildcard.
// Quote each CRT argument separately, including the executable when it contains spaces.
function javaArguments(launch) {
  if (process.platform !== 'win32' || !launch.args.some(arg => /[^\x00-\x7f]|\?/.test(arg))) {
    return { args: launch.args, options: {} };
  }
  const quote = arg => '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
  return { args: launch.args.map(quote), options: { windowsVerbatimArguments: true, argv0: quote(launch.executable) } };
}

async function runSyntaxBatch(launch, inputs, signal) {
  signal?.throwIfAborted();
  const { args, options } = javaArguments({ ...launch, args: [...launch.args, 'check-syntax', '--format', 'json', '--', ...inputs] });
  if (process.platform === 'win32' && args.join(' ').length + launch.executable.length + inputs.length * 2 > 32000) {
    throw new Error('文件路径合计超过 Windows 命令行长度限制，请分批检查。');
  }
  const env = { ...launch.env, MAESTRO_DISABLE_UPDATE_CHECK: 'true', MAESTRO_CLI_NO_ANALYTICS: '1',
    MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true' };
  delete env.MAESTRO_HARMONYOS_INTERACTIVE;
  const result = await new Promise((resolve, reject) => {
    const child = childProcess.spawn(launch.executable, args, {
      cwd: launch.cwd, env, ...options, windowsHide: true, shell: false, signal, timeout: 60000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    let bytes = 0;
    const collect = (chunk, output) => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) {
        if (!child.killed) child.kill();
        reject(new Error('Maestro 批量检查输出超过 8 MiB，请分批检查。'));
      } else if (output) chunks.push(chunk);
    };
    child.stdout.on('data', chunk => collect(chunk, true));
    // JVM startup banners may contain private environment options. Never include them in reports.
    child.stderr.on('data', chunk => collect(chunk, false));
    child.stdout.once('error', reject);
    child.stderr.once('error', reject);
    child.once('error', reject);
    child.once('close', code => {
      if (child.killed || code == null) reject(new Error('Maestro 批量检查超时或已终止。'));
      else resolve({ code, stdout: Buffer.concat(chunks).toString('utf8') });
    });
  });
  signal?.throwIfAborted();
  if (!result.stdout.trim().startsWith('{')) throw new Error(`CLI 未返回批量语法报告（退出码 ${result.code}）。请使用配套的 Maestro 2.14.0 或更高版本。`);
  return decodeSyntax(result, launch.cwd, inputs);
}

module.exports = { decodeSyntax, syntaxInputs, javaArguments, runSyntaxBatch };
