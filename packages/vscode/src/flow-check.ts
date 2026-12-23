import * as path from 'node:path';
import { object, string } from './protocol';
import { syntaxSummary } from './syntax-location';

export interface FlowDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  file: string;
  line?: number;
  column?: number;
  message: string;
}
export interface FlowCheck {
  status: 'passed' | 'blocked' | 'deferred';
  diagnostics: FlowDiagnostic[];
  assets: { kind: 'screenshot' | 'media'; path: string }[];
  syntaxOnly?: boolean;
}
export interface CheckProcess { code: number; stdout: string; output: string }

const position = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff;
const fileName = (value: unknown): value is string => string(value, 32768) && path.isAbsolute(value);
const onlyKeys = (value: object, keys: string[]) => Object.keys(value).every(key => keys.includes(key));

function invalid(result: CheckProcess): Error {
  const detail = result.output ? syntaxSummary(result.output) : '';
  return new Error(`Maestro 检查器未返回有效结果（退出码 ${result.code}）。${detail}`);
}

function readJson(result: CheckProcess): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(result.stdout); } catch { throw invalid(result); }
  if (!object(value)) throw invalid(result);
  return value;
}

// Only a picocli argument error for the feature we just requested permits a downgrade.
export function unsupported(result: CheckProcess, feature: 'harmonyos-check' | '--format'): boolean {
  if (result.code !== 2) return false;
  const first = result.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim().split(/\r?\n/, 1)[0];
  return feature === 'harmonyos-check'
    ? /^(?:Unmatched arguments? (?:from|at) index \d+|Unknown (?:sub)?command): 'harmonyos-check'(?:,|$)/.test(first)
    : /^Unknown options?: '--format'(?:,|$)/.test(first);
}

export function parseFlowCheck(result: CheckProcess): FlowCheck {
  const doc = readJson(result);
  const { protocol, schemaVersion, status, diagnostics, assets } = doc;
  if (!onlyKeys(doc, ['protocol', 'schemaVersion', 'status', 'diagnostics', 'assets']) ||
      protocol !== 'maestro.harmonyos.flow-check' || schemaVersion !== 1 ||
      !Array.isArray(diagnostics) || !Array.isArray(assets)) throw invalid(result);
  const findings = diagnostics.map((item: unknown): FlowDiagnostic => {
    if (!object(item) || !onlyKeys(item, ['severity', 'code', 'file', 'message', 'line', 'column']) ||
        !fileName(item.file) || !string(item.message, 1024 * 1024) || !item.message ||
        !string(item.code) || !item.code || (item.severity !== 'error' && item.severity !== 'warning') ||
        (item.line !== undefined && !position(item.line)) || (item.column !== undefined && !position(item.column))) throw invalid(result);
    return { severity: item.severity, code: item.code, file: item.file, message: item.message,
      line: item.line ?? undefined, column: item.column ?? undefined };
  });
  const error = findings.find(issue => issue.severity === 'error');
  if ((status !== 'passed' && status !== 'deferred' && status !== 'blocked' && status !== 'error') ||
      result.code !== (status === 'error' ? 2 : status === 'blocked' ? 1 : 0) ||
      (status === 'passed') !== (findings.length === 0) || !!error !== (status === 'blocked' || status === 'error') ||
      !assets.every(asset => object(asset) && onlyKeys(asset, ['kind', 'path']) &&
        (asset.kind === 'screenshot' || asset.kind === 'media') && fileName(asset.path)) ||
      new Set(assets.map(asset => asset.kind + '\0' + asset.path)).size !== assets.length) {
    throw invalid(result);
  }
  if (status === 'error') throw new Error(`Maestro 检查器执行失败。${error!.file} ${error!.message}`);
  return { status, diagnostics: findings, assets };
}

// Maestro 2.13/2.14 include referenced files relative to the CLI's working directory.
export function parseSyntaxJson(result: CheckProcess, root: string): FlowCheck {
  const { files, summary } = readJson(result);
  if (!Array.isArray(files) || !files.length || !object(summary)) throw invalid(result);
  const diagnostics: FlowDiagnostic[] = [];
  for (const entry of files) {
    if (!object(entry) || !string(entry.path, 32768) || !entry.path || !Array.isArray(entry.findings)) throw invalid(result);
    if (string(entry.error) && entry.error) throw new Error(`Maestro 语法检查器执行失败。${entry.path} ${entry.error}`);
    if (entry.error != null) throw invalid(result);
    const file = path.resolve(root, entry.path);
    for (const item of entry.findings) {
      if (!object(item) || !position(item.line) || !position(item.column) || !string(item.code) || !item.code ||
          !string(item.title) || !item.title || !string(item.message, 1024 * 1024)) throw invalid(result);
      const message = item.message ? `${item.title}: ${item.message}` : item.title;
      diagnostics.push({ severity: 'error', code: item.code, file, line: item.line, column: item.column, message });
    }
  }
  // This fallback accepts one file argument. Upstream counts arguments only, excluding referenced children.
  if (summary.filesNotRead !== 0 || summary.errors !== diagnostics.length || summary.files !== 1 ||
      summary.filesWithErrors !== result.code || result.code !== (diagnostics.length ? 1 : 0)) throw invalid(result);
  return { status: diagnostics.length ? 'blocked' : 'passed', diagnostics, assets: [], syntaxOnly: true };
}
