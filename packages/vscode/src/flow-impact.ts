import * as path from 'node:path';
import { pathKey } from './file-path';
import type { CheckProcess } from './flow-check';

export type ImpactStep = { from: string; line: number | null; to: string; kind: 'flow' | 'script' | 'screenshot' | 'media'; conditional: boolean };
export type ImpactEntry = {
  file: string; ordered: boolean; recording: boolean; affected: boolean; direct: boolean; truncated: boolean;
  paths: ImpactStep[][];
};
export type ImpactSuite = {
  suite: string; config: string | null; inputs: string[]; status: 'exact' | 'full' | 'blocked' | 'error';
  reasons: Array<{ code: string; file: string; line?: number }>; entries: ImpactEntry[];
};
export type ImpactQuery = { suites: string[]; changed: string[] };
export interface ImpactReport {
  protocol: 'maestro.harmonyos.impact'; schemaVersion: 1; changed: string[];
  includeTags: string[]; excludeTags: string[]; suites: ImpactSuite[];
}

function invalid(): never { throw new Error('影响分析与所选套件不匹配，或回执不完整。请检查 CLI 版本。'); }

export function workspacePath(file: unknown, directory = false): file is string {
  if (directory && file === '.') return true;
  return typeof file === 'string' && file.length > 0 && file.length <= 32768 && !/[\x00-\x1f\\:]/.test(file) &&
    file.split('/').every(part => !!part && part !== '.' && part !== '..');
}

export function impactQuery(root: string, suites: string[], changes: string[]): ImpactQuery {
  const relative = (files: string[], dirs = false) => {
    const values = new Map<string, string>();
    for (const file of files) {
      const full = path.resolve(root, file);
      const key = pathKey(full);
      const rel = path.relative(root, full).split(path.sep).join('/') || '.';
      if (!workspacePath(rel, dirs)) throw new Error('请选择当前工作区内的套件和改动文件。');
      if (!values.has(key)) values.set(key, rel);
    }
    return [...values.values()];
  };
  const query = { suites: relative(suites, true), changed: relative(changes) };
  if (!query.suites.length || query.suites.length > 32 || query.changed.length > 200) {
    throw new Error('一次可分析 1～32 个套件目录和最多 200 份改动文件。');
  }
  return query;
}

const line = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0 && Number(n) <= 0x7fffffff;
const keys = (v: unknown, allowed: string[]) => !!v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).every(k => allowed.includes(k));
const yaml = (name: string) => workspacePath(name) && /\.ya?ml$/i.test(name);
const codes = { exact: 0, blocked: 1, error: 2, full: 3 };

export function parseImpact(result: CheckProcess, query: ImpactQuery): ImpactReport {
  let data: ImpactReport;
  try { data = JSON.parse(result.stdout); } catch {
    if (result.code === 2 && /(?:Unmatched argument|Unknown (?:sub)?command)[^\n]*'harmonyos-impact'/.test(result.output)) {
      throw new Error('当前 CLI 不支持影响分析。请更新配套 CLI，仍可使用原有的语法检查和回放。');
    }
    throw new Error('无法读取影响分析结果。请检查套件目录、工作区范围和 CLI 版本。');
  }
  if (!keys(data, ['protocol', 'schemaVersion', 'changed', 'suites', 'includeTags', 'excludeTags']) ||
      data.protocol !== 'maestro.harmonyos.impact' || data.schemaVersion !== 1 ||
      !Array.isArray(data.changed) || data.changed.length !== query.changed.length ||
      data.changed.some((file, i) => file !== query.changed[i]) ||
      !Array.isArray(data.includeTags) || data.includeTags.length || !Array.isArray(data.excludeTags) || data.excludeTags.length ||
      !Array.isArray(data.suites) || data.suites.length !== query.suites.length) invalid();
  let remaining = 4096;
  data.suites.forEach((s, i) => {
    if (!keys(s, ['suite', 'config', 'entries', 'status', 'reasons', 'inputs']) || s.suite !== query.suites[i] ||
        (s.config !== null && !yaml(s.config)) || !Object.hasOwn(codes, s.status) ||
        !Array.isArray(s.inputs) || s.inputs.some(f => !workspacePath(f)) ||
        !Array.isArray(s.reasons) || (s.reasons.length === 0) !== (s.status === 'exact') ||
        !Array.isArray(s.entries) || (!s.entries.length && (s.status === 'exact' || s.status === 'full'))) invalid();
    for (const reason of s.reasons) {
      if (!keys(reason, ['file', 'code', 'line']) || !workspacePath(reason.file, true) ||
          typeof reason.code !== 'string' || !/^[A-Z0-9_]{1,80}$/.test(reason.code) ||
          (reason.line !== undefined && !line(reason.line))) invalid();
    }
    const inputs = new Set(s.inputs);
    const seen = new Set<string>();
    for (const e of s.entries) {
      if (--remaining < 0 || !keys(e, ['file', 'direct', 'ordered', 'recording', 'affected', 'truncated', 'paths']) ||
          !yaml(e.file) || !inputs.has(e.file) || (s.suite !== '.' && !e.file.startsWith(s.suite + '/')) || seen.has(pathKey(e.file)) ||
          ![e.ordered, e.recording, e.affected, e.direct, e.truncated].every(v => typeof v === 'boolean') ||
          !Array.isArray(e.paths) || e.paths.length > 32 || (e.truncated && e.paths.length !== 32) ||
          e.affected !== (e.direct || e.paths.length > 0) || (!data.changed.length && e.affected)) invalid();
      seen.add(pathKey(e.file));
      for (const chain of e.paths) {
        if (!Array.isArray(chain) || !chain.length || chain.length > 65) invalid();
        let file = e.file;
        for (const step of chain) {
          if (!keys(step, ['from', 'line', 'to', 'kind', 'conditional']) || step.from !== file || !yaml(step.from) ||
              !workspacePath(step.to) || !['flow', 'script', 'screenshot', 'media'].includes(step.kind) ||
              typeof step.conditional !== 'boolean' || !(step.line === null || line(step.line))) invalid();
          file = step.to;
        }
      }
    }
  });
  const expected = (['error', 'blocked', 'full', 'exact'] as const).find(status => data.suites.some(s => s.status === status));
  if (!expected || codes[expected] !== result.code) invalid();
  return data;
}

// The default planner glob is "*". Nested YAML copies written by a run do not
// introduce new entries. Always track known inputs and configured (possibly
// recursive) suites, including renames of directories that contain those inputs.
export function impactWatcher(root: string, report: ImpactReport, inputs: ReadonlySet<string>) {
  const base = pathKey(root);
  const tracked = new Set(inputs);
  const suites = report.suites.map(s => ({ dir: pathKey(path.join(root, s.suite)), nested: !!s.config }));
  for (const { dir } of suites) tracked.add(dir);
  for (const file of [...tracked]) {
    if (file === base) continue;
    for (let parent = path.dirname(file); parent !== base && !tracked.has(parent); parent = path.dirname(parent)) {
      if (parent === path.dirname(parent)) break;
      tracked.add(parent);
    }
  }
  return (file: string) => tracked.has(file) || /\.ya?ml$/i.test(file) &&
    suites.some(({ dir, nested }) => path.dirname(file) === dir || nested && file.startsWith(path.join(dir, path.sep)));
}

// Every suite has its own completeness boundary. Never silently select a subset of a blocked run.
export function recommended(suite: ImpactSuite, changed: boolean) {
  if (suite.status === 'error' || suite.status === 'blocked') return [];
  return suite.entries.filter(entry => !changed || suite.status === 'full' || entry.affected);
}

export function impactSummary(report: ImpactReport) {
  const total = report.suites.reduce((n, s) => n + s.entries.length, 0);
  const selected = report.suites.flatMap(s => recommended(s, report.changed.length > 0));
  const blocked = report.suites.some(s => ['blocked', 'error'].includes(s.status));
  const full = report.suites.filter(s => s.status === 'full').length;
  const label = blocked ? '分析不完整，请先查看诊断' : !report.changed.length ? '已列出 ' + total + ' 个入口' :
    !selected.length ? '所选范围内未找到引用' : '建议复测 ' + selected.length + ' / ' + total + ' 个入口';
  return { label: label + (full ? '，' + full + ' 个套件需全量复测' : ''), blocked, selected, total };
}
