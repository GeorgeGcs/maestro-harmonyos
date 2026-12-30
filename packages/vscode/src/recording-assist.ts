import { UiNode } from './protocol';
import { changingLabel, editableField, literalSelector, transientId } from './selector-preview';

type PageNode = Pick<UiNode, 'nodeId' | 'inApp' | 'className' | 'resourceId' | 'text'>;
type Anchor = { nodeId: string; source: 'resource-id' | 'text'; value: string; title: boolean };
export interface Page {
  anchors: Map<string, Anchor | null>;
  seen: Set<string>;
  dialog: boolean;
}
export interface PageChange { reason: string; candidates: Anchor[] }
export interface AssertionHint {
  snapshotId: string; nodeId: string; selectorSource: Anchor['source']; reason: string; yaml: string;
}

function usable(value: string): boolean {
  return value.length <= 96 && !!literalSelector(value) && !value.includes('${') &&
    !/(?:passw(?:or)?d|secret|token|otp|验证码|密码|密钥|[•●*]{3}|[\u2028\u2029\u202a-\u202e\u2066-\u2069])/i.test(value);
}

// One vote per distinct control, even when both its ID and label changed.
// Keep a small summary of the previous screen, never its PNG or typed values.
export function recordingPage(nodes: Iterable<PageNode>): Page {
  const anchors = new Map<string, Anchor | null>(), seen = new Set<string>();
  let dialog = false;
  for (const node of nodes) {
    if (!node.inApp || editableField(node.className) || /keyboard|toast|progress|statusbar/i.test(node.className)) continue;
    if (/dialog|popup|actionsheet/i.test(node.className)) dialog = true;
    const id = node.resourceId, text = node.text;
    const hasId = usable(id) && !transientId(id) && !/^\d+$|^(?:root|container|window|content)$|\d{6,}|@/i.test(id);
    const hasText = text.length <= 40 && usable(text) && !changingLabel(text) &&
      !/[\d@:/\\]/.test(text) && /\p{L}/u.test(text);
    if (!hasId && !hasText) continue;
    const idKey = 'id:' + (hasId ? id.slice(id.lastIndexOf('/') + 1).toLowerCase() : '');
    const textKey = 'text:' + (hasText ? text.toLowerCase() : '');
    if (hasId) seen.add(idKey);
    if (hasText) seen.add(textKey);
    const key = hasId ? idKey : textKey;
    const title = /heading|title|header|标题/i.test(node.className) || (hasId && /heading|title|header/i.test(id));
    anchors.set(key, anchors.has(key) ? null : {
      nodeId: node.nodeId, source: hasId ? 'resource-id' : 'text', value: hasId ? id : text, title,
    });
  }
  return { anchors, seen, dialog };
}

export function pageChange(before: Page, after: Page): PageChange | undefined {
  const removed = [...before.anchors.keys()].filter(k => !after.seen.has(k)).length;
  const added = [...after.anchors].filter(([k]) => !before.seen.has(k));
  // A switch, a changing value or a newly visible single button isn't a navigation.
  if (before.anchors.size < 2 || added.length < 2) return;
  const openedDialog = !before.dialog && after.dialog;
  // A long list can open a short one with the same tab bar (and vice versa). Compare
  // the union once, so unchanged navigation controls aren't counted on both sides.
  const distinct = new Set([...before.anchors.keys(), ...after.anchors.keys()]).size;
  if (!openedDialog && (removed < 2 || (removed + added.length) * 2 < distinct)) return;
  const candidates = added.map(([, node]) => node).filter((node): node is Anchor => !!node);
  if (!candidates.length) return;
  const score = (item: Anchor) => (item.source === 'resource-id' ? 2 : 0) + Number(item.title);
  candidates.sort((a, b) => score(b) - score(a));
  return { reason: openedDialog ? '检测到应用内弹窗' : `页面可能已切换，新增 ${added.length} 个标识，消失 ${removed} 个`,
    candidates };
}

// Only operate on whole recorder-generated commands, never on user-authored YAML.
// Breaks represent a skipped gesture, a disconnected session or a failed action.
export function groupRepeatedSteps(steps: readonly string[], breaks?: ReadonlySet<number>): string[] {
  const result: string[] = [];
  for (let i = 0; i < steps.length;) {
    const step = steps[i];
    let next = i + 1;
    if (/^- (?:tapOn|swipe):\n/.test(step) && !/^\s*#|^ +point:|\n- |\$\{/m.test(step)) {
      while (next < steps.length && !breaks?.has(next) && steps[next] === step) next++;
    }
    result.push(next === i + 1 ? step :
      `- repeat:\n    times: ${next - i}\n    commands:\n` + step.split('\n').map(line => '      ' + line).join('\n'));
    i = next;
  }
  return result;
}
