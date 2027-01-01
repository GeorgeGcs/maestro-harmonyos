import * as path from 'node:path';
import { pathKey } from './file-path';
import type { CheckProcess } from './flow-check';

export type ImpactStep = { from: string; line: number | null; to: string; kind: 'flow' | 'script' | 'screenshot' | 'media' | 'regions'; conditional: boolean };
export type ImpactEntry = {
  file: string; ordered: boolean; recording: boolean; affected: boolean; direct: boolean; truncated: boolean;
  paths: ImpactStep[][];
};
export type ImpactSuite = {
  suite: string; config: string | null; inputs: string[]; status: 'exact' | 'full' | 'blocked' | 'error';
  reasons: Array<{ code: string; file: string; line?: number }>; entries: ImpactEntry[];
};
export type ImpactQuery = { suites: string[]; changed: string[]; since?: string };
export interface ImpactReport {
  protocol: 'maestro.harmonyos.impact'; schemaVersion: 1; changed: string[];
  includeTags: string[]; excludeTags: string[]; suites: ImpactSuite[];
  git?: { base: string; head: string };
}

function invalid(): never { throw new Error('影响分析与所选套件不匹配，或回执不完整。请检查 CLI 版本。'); }

export function workspacePath(file: unknown, directory = false): file is string {
  if (directory && file === '.') return true;
  return typeof file === 'string' && file.length > 0 && file.length <= 32768 && !/[\x00-\x1f\\:]/.test(file) &&
    file.split('/').every(part => !!part && part !== '.' && part !== '..');
}

export function revisionError(value: string) {
  if (!value || value.length > 255 || value.includes('..') || /[\r\n]/.test(value) ||
      !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*(?:[~^][0-9]*)*$/.test(value)) {
    return '请输入本地 Git 引用，例如 HEAD、HEAD~1、origin/main 或提交哈希。';
  }
  return undefined;
}

export function impactQuery(root: string, suites: string[], changes: string[], since?: string): ImpactQuery {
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
  if (since === undefined) return query;
  if (changes.length) throw new Error('请分别查询手选文件与 Git 改动。');
  const error = revisionError(since);
  if (error) throw new Error(error);
  return { ...query, since };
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
    if (query.since !== undefined) {
      throw new Error('未能读取 Git 改动。请检查本地 Git、基线提交和合并冲突，确认使用支持 --changed-since 的 CLI。也可手选改动文件。');
    }
    throw new Error('无法读取影响分析结果。请检查套件目录、工作区范围和 CLI 版本。');
  }
  if (!keys(data, ['protocol', 'schemaVersion', 'changed', 'suites', 'includeTags', 'excludeTags', 'git']) ||
      data.protocol !== 'maestro.harmonyos.impact' || data.schemaVersion !== 1 ||
      !Array.isArray(data.changed) || data.changed.length > 200 || data.changed.some(f => !workspacePath(f)) ||
      !Array.isArray(data.includeTags) || data.includeTags.length || !Array.isArray(data.excludeTags) || data.excludeTags.length ||
      !Array.isArray(data.suites) || data.suites.length !== query.suites.length) invalid();
  if (query.since === undefined) {
    if (data.git !== undefined || data.changed.length !== query.changed.length ||
        data.changed.some((file, i) => file !== query.changed[i])) invalid();
  } else {
    const oid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(v);
    if (query.changed.length || revisionError(query.since) || !data.git || !keys(data.git, ['base', 'head']) ||
        !oid(data.git.base) || !oid(data.git.head) || data.git.base.length !== data.git.head.length ||
        (query.since === 'HEAD' && data.git.base !== data.git.head) ||
        new Set(data.changed.map(f => pathKey(f))).size !== data.changed.length) invalid();
  }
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
              !workspacePath(step.to) || !['flow', 'script', 'screenshot', 'media', 'regions'].includes(step.kind) ||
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

export function recommendedFor(report: ImpactReport, suite: ImpactSuite) {
  // "List suites" and "git diff found nothing" both have zero paths. Only the former means all entries.
  if (report.git && !report.changed.length) return [];
  const matches = recommended(suite, !!report.changed.length);
  if (matches.length && (suite.config || suite.entries.some(e => e.ordered))) return suite.entries;
  return matches;
}

export function impactSummary(report: ImpactReport) {
  const total = report.suites.reduce((n, s) => n + s.entries.length, 0);
  const selected = report.suites.flatMap(s => recommendedFor(report, s));
  const blocked = report.suites.some(s => ['blocked', 'error'].includes(s.status));
  const full = report.suites.filter(s => report.changed.length && recommendedFor(report, s).length &&
    (s.status === 'full' || s.config || s.entries.some(e => e.ordered))).length;
  const label = blocked ? '分析不完整，请先查看诊断' : !report.changed.length ?
    (report.git ? 'Git 未发现改动，无需复测' : '已列出 ' + total + ' 个入口') :
    !selected.length ? '所选范围内未找到引用' : '建议复测 ' + selected.length + ' / ' + total + ' 个入口';
  return { label: label + (full ? '，' + full + ' 个套件需全量复测' : ''), blocked, selected, total };
}

export function recommendedRun(report: ImpactReport) {
  const summary = impactSummary(report);
  if (summary.blocked) throw new Error('请先解决套件诊断并刷新，本次未运行。');
  if (!report.git && !report.changed.length) throw new Error('请先分析 Git 改动或选择改动文件。整套回放可从测试视图启动。');
  const seen = new Set<string>();
  for (const entry of summary.selected) {
    const id = pathKey(entry.file);
    if (seen.has(id)) throw new Error('套件包含重复入口，请选择不重叠的目录。');
    seen.add(id);
  }
  const partial = report.suites.some(s => {
    const count = recommendedFor(report, s).length;
    return count > 0 && count < s.entries.length;
  });
  const details = [
    report.git && 'Git 基线 ' + report.git.base.slice(0, 10) + '，共 ' + report.changed.length + ' 处改动',
    partial && '部分入口将单独运行。请确认它们不依赖其他入口准备状态。',
    summary.selected.some(e => e.recording) && '所选用例含录屏。',
    ...summary.selected.slice(0, 8).map(e => e.file),
    summary.selected.length > 8 && '另有 ' + (summary.selected.length - 8) + ' 个入口，完整清单见侧栏。',
  ].filter(Boolean).join('\n');
  return { ...summary, details };
}
