import * as path from 'node:path';
import type { Launch } from './bridge';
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
  assets: { kind: 'screenshot' | 'media' | 'regions'; path: string }[];
  syntaxOnly?: boolean;
}
export interface CheckProcess { code: number; stdout: string; output: string }

export interface SyntaxBatch {
  code: 0 | 1 | 2;
  entries: Array<{ file: string; error: string | null; diagnostics: FlowDiagnostic[] }>;
  summary: { files: number; filesWithErrors: number; filesNotRead: number; errors: number };
}

export const syntax: {
  syntaxInputs(root: string, files: string[]): Promise<string[]>;
  javaArguments(launch: Launch): { args: string[]; options: { windowsVerbatimArguments?: boolean; argv0?: string } };
  decodeSyntax(result: CheckProcess, root: string, inputs?: string[]): SyntaxBatch;
  runSyntaxBatch(launch: Launch, inputs: string[], signal: AbortSignal): Promise<SyntaxBatch>;
} = require('../evidence-report/scripts/flow-syntax.cjs');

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
        (asset.kind === 'screenshot' || asset.kind === 'media' || asset.kind === 'regions') && fileName(asset.path)) ||
      new Set(assets.map(asset => asset.kind + '\0' + asset.path)).size !== assets.length) {
    throw invalid(result);
  }
  if (status === 'error') throw new Error(`Maestro 检查器执行失败。${error!.file} ${error!.message}`);
  return { status, diagnostics: findings, assets };
}

// Maestro 2.13/2.14 include referenced files relative to the CLI's working directory.
export function parseSyntaxJson(result: CheckProcess, root: string): FlowCheck {
  const { diagnostics } = syntax.decodeSyntax(result, root).entries[0];
  return { status: diagnostics.length ? 'blocked' : 'passed', diagnostics, assets: [], syntaxOnly: true };
}
