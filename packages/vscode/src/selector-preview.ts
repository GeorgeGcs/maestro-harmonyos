import { object, scopedParent, transientPart, selectorSources, SelectorSource, Snapshot, string, UiNode } from './protocol';

export type Selector = { field: 'id' | 'text'; value: string; literal: RegExp };

// RNOH can synthesize ComponentName(tag)@address. Do not discard ordinary IDs with digits.
export function runtimeId(value: unknown): boolean {
  return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_.]*\([0-9]+\)@(?:0[xX])?[0-9a-fA-F]{6,16}$/.test(value);
}

// Numeric test ids are valid. Only demote identifiers with a recognisable volatile part.
export function transientId(value: string): boolean {
  return runtimeId(value) || transientPart.test(value);
}

export const editableField = (type: string): boolean => /input|edittext|textfield|textarea|password|searchbox|richEditor/i.test(type);
export const changingLabel = (value: string): boolean =>
  /(?:\d{1,2}[:：]\d{2}|\d+[.,]?\d*\s*[%％]|(?:[¥$€￥]\s*\d)|\d{4,}|@|https?:\/\/)/i.test(value);

const escapePattern = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function literalSelector(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) return;
  // Escape the regex operators and the braces used in Maestro expressions.
  return JSON.stringify(escapePattern(value));
}

export function selectorCandidates(id: unknown, ...labels: unknown[]): Selector[] {
  const result: Selector[] = [];
  const add = (field: Selector['field'], value: unknown) => {
    if (typeof value !== 'string' || literalSelector(value) === undefined) return;
    const pattern = escapePattern(value);
    result.push({ field, value, literal: new RegExp(`^(?:${pattern})(?![\\s\\S])`, 'iu') });
  };
  if (!runtimeId(id)) add('id', id);
  for (const label of new Set(labels)) {
    add('text', label);
  }
  return result;
}

export function matchesSelector({ field, value, literal }: Selector, id: unknown, ...labels: unknown[]): boolean {
  // Maestro Flow matching uses Unicode case-insensitive Java regexes.
  const literalMatches = (candidate: string) => literal.test(candidate);
  if (field === 'id') return typeof id === 'string' && (literalMatches(id) || literalMatches(id.substring(id.lastIndexOf('/') + 1)));
  const pattern = escapePattern(value);
  // Maestro also accepts the exact regex source when comparing text and hints.
  return labels.some(label => {
    if (typeof label !== 'string') return false;
    const spaced = label.replace(/\n/g, ' ');
    return literalMatches(label) || label === pattern || literalMatches(spaced) || spaced === pattern;
  });
}

export interface PreviewChoice {
  source?: SelectorSource; parentNodeId?: string; yaml: string; count: number; unique: boolean; matches: string[];
}

export function previewSelectors(nodes: readonly UiNode[], target: UiNode): PreviewChoice[] {
  return selectorCandidates(target.resourceId, target.text, target.hintText).filter(selector => !selector.value.includes('${')).map(selector => {
    const matched = nodes.filter(node => matchesSelector(selector, node.resourceId, node.text, node.hintText,
      node.accessibilityText, node.error));
    return {
      yaml: `${selector.field}: ${literalSelector(selector.value)}`,
      count: matched.length,
      unique: matched.length === 1 && matched[0].nodeId === target.nodeId,
      matches: matched.slice(0, 200).map(node => node.nodeId),
    };
  });
}

// The CLI knows about nodes omitted from the image (including hidden duplicates).
// Only accept a literal selector for a field actually present on this selected node.
export function readSelectorPreview(reply: unknown, snapshot: Snapshot, node: UiNode): PreviewChoice[] {
  const invalid = () => new Error('选择器与当前画面不一致，请刷新后重新选择。');
  if (!object(reply) || reply.snapshotId !== snapshot.snapshotId || reply.nodeId !== node.nodeId ||
      typeof reply.accessibility !== 'boolean' || !Array.isArray(reply.candidates) ||
      reply.candidates.length > selectorSources.length) throw invalid();
  const ids = new Set(snapshot.nodes.map(n => n.nodeId));
  const seen = new Set<string>();
  const choices = reply.candidates.map((raw: unknown): PreviewChoice => {
    if (!object(raw) || !selectorSources.includes(raw.source as SelectorSource) ||
        !string(raw.yaml, 8192) || typeof raw.unique !== 'boolean' ||
        typeof raw.count !== 'number' || !Number.isSafeInteger(raw.count) || raw.count < 0 ||
        !Array.isArray(raw.matches) || raw.matches.length > Math.min(200, raw.count) ||
        raw.matches.some(id => !ids.has(id)) || new Set(raw.matches).size !== raw.matches.length) throw invalid();
    const source = raw.source as SelectorSource;
    const id = source === 'resource-id';
    const value = id ? node.resourceId : node[source];
    if (!value || !literalSelector(value) || value.includes('${') || (id && runtimeId(value)) ||
        (source === 'accessibilityText' && !reply.accessibility) || seen.has(source)) throw invalid();
    seen.add(source);
    // java.util.regex.Pattern.quote splits the quote around every literal \E.
    const pattern = '\\Q' + value.replaceAll('\\E', '\\E\\\\E\\Q') + '\\E';
    const prefix = id ? 'id: ' : 'text: ';
    if (!raw.yaml.startsWith(prefix) || /[\r\n]/.test(raw.yaml) ||
        raw.unique !== (raw.count === 1 && raw.matches[0] === node.nodeId)) throw invalid();
    try {
      if (JSON.parse(raw.yaml.slice(prefix.length)) !== pattern) throw invalid();
    } catch { throw invalid(); }
    return { source, yaml: prefix + JSON.stringify(pattern), unique: raw.unique, count: raw.count, matches: raw.matches };
  });
  if (snapshot.scopedSelectorVersion !== 1) return choices;
  if (!Array.isArray(reply.scoped) || reply.scoped.length > choices.length) throw invalid();
  const scoped: PreviewChoice[] = [];
  for (const raw of reply.scoped) {
    if (!object(raw) || Object.keys(raw).some(k => !['source', 'parentNodeId'].includes(k))) throw invalid();
    const base = choices.find(c => c.source === raw.source && c.count > 1);
    const parent = scopedParent(snapshot, node.nodeId, raw.parentNodeId);
    if (!base || !parent || scoped.some(c => c.source === base.source)) throw invalid();
    const yaml = base.yaml + '\nchildOf:\n  id: ' + JSON.stringify('\\Q' + parent.resourceId + '\\E');
    scoped.push({ source: base.source, parentNodeId: parent.nodeId, yaml, unique: true, count: 1, matches: [node.nodeId] });
  }
  return [...choices, ...scoped];
}

/** Keep all manual alternatives. Prefer a durable label over a generated identifier or typed value. */
export function preferredChoice(node: UiNode, choices: PreviewChoice[]): PreviewChoice | undefined {
  const rank = (source: SelectorSource | undefined): number => {
    if (source === 'resource-id') return transientId(node.resourceId) ? 4 : 0;
    if (!source) return 0;
    if (source === 'text' && editableField(node.className)) return 6;
    if (changingLabel(node[source] ?? '')) return 5;
    return source === 'text' ? 1 : source === 'hintText' ? 2 : 3;
  };
  return choices.filter(c => c.unique).sort((a, b) => rank(a.source) - rank(b.source))[0];
}

export function selectionNote(node: UiNode, choices: PreviewChoice[]): string {
  const notes: string[] = [];
  if (choices.some(c => c.parentNodeId)) notes.push('页面中有同名控件，可用 childOf 限定到当前容器。');
  if (runtimeId(node.resourceId)) notes.push('ID 含运行时地址，重新启动应用后可能改变，已排除。');
  else if (transientId(node.resourceId)) notes.push('ID 含可能变化的标识，优先使用唯一的固定文案。');
  if (editableField(node.className) && node.text) notes.push('输入框的当前值可能变化，建议选择 ID 或提示语。');
  if (node.enabled === false) notes.push('控件已禁用，可断言状态，不能点击。');
  if (node.accessibilityText && !choices.some(c => c.source === 'accessibilityText') &&
      ![node.hintText, node.text].includes(node.accessibilityText)) {
    notes.push('存在无障碍文本。仅当录制和回放都启用扩展布局时才用它定位。');
  }
  if (choices.length && !choices.some(c => c.unique)) notes.push('匹配不唯一，请选有稳定标识的父控件，或手动限定范围。');
  if (!choices.length) notes.push('当前控件缺少可用标识，可给应用补充测试 ID，或手动选择坐标并添加点击后断言。');
  return notes.join(' ');
}
