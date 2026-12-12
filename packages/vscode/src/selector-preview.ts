import { UiNode } from './protocol';

export type Selector = { field: 'id' | 'text'; value: string; literal: RegExp };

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
    const pattern = escapePattern(value.replace(/[İı]/g, 'i'));
    result.push({ field, value, literal: new RegExp(`^(?:${pattern})(?![\\s\\S])`, 'iu') });
  };
  add('id', id);
  for (const label of new Set(labels)) {
    add('text', label);
  }
  return result;
}

export function matchesSelector({ field, value, literal }: Selector, id: unknown, ...labels: unknown[]): boolean {
  // Maestro Flow matching uses Unicode case-insensitive Java regexes.
  const literalMatches = (candidate: string) => literal.test(candidate.replace(/[İı]/g, 'i'));
  if (field === 'id') return typeof id === 'string' && (literalMatches(id) || literalMatches(id.substring(id.lastIndexOf('/') + 1)));
  const pattern = escapePattern(value);
  // Maestro also accepts the exact regex source when comparing text and hints.
  return labels.some(label => {
    if (typeof label !== 'string') return false;
    const spaced = label.replace(/\n/g, ' ');
    return literalMatches(label) || label === pattern || literalMatches(spaced) || spaced === pattern;
  });
}

export function previewSelectors(nodes: readonly UiNode[], target: UiNode) {
  return selectorCandidates(target.resourceId, target.text, target.hintText).map(selector => {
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
