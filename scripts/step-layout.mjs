// Shared by both workbenches and the offline HTML report. Only read a single
// execution's evidence entry. UI text participates in equality, never in output.
import { createHash } from 'node:crypto';

const limit = 4 * 1024 * 1024;
const maxListed = 512;
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const idOf = value => typeof value === 'string' && /^[\p{L}_][\p{L}\p{N}_.:-]{0,127}$/u.test(value) ? value : undefined;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const truth = value => value === true || value === 'true';
const absent = value => value === false || value === 'false';
const states = ['enabled', 'checked', 'selected', 'focused', 'clickable'];
const labels = ['text', 'hintText', 'accessibilityText', 'error'];

function box(value) {
  if (typeof value !== 'string') return;
  const match = /^\[(\d{1,6}),(\d{1,6})\]\[(\d{1,6}),(\d{1,6})\]$/.exec(value);
  if (!match) return;
  const [left, top, right, bottom] = match.slice(1).map(Number);
  if (left < right && top < bottom) return [left, top, right, bottom];
}

// Keep uniqueness checks independent of display truncation. An offscreen
// duplicate still rules out treating an ID as a global identity.
function parseTree(bytes) {
  if (!bytes || bytes.length > limit) return;
  let tree;
  try { tree = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)); } catch { return; }
  const viewport = box(tree?.attributes?.bounds);
  if (!viewport || viewport[0] || viewport[1]) return;
  const [, , width, height] = viewport;
  const elements = [], ids = new Map(), scoped = new Map();
  const stack = [{ node: tree, depth: 0, visible: true }];
  const add = (map, key, value) => map.set(key, map.has(key) ? null : value);
  while (stack.length) {
    const { node, parent, depth, visible } = stack.pop();
    if (!isObject(node) || !isObject(node.attributes) || elements.length >= 20000 || depth > 256) return;
    const a = node.attributes;
    const id = idOf(a['resource-id'] || a.id);
    const type = idOf(a.class || a.type) ?? 'Node';
    const owner = typeof a.bundleName === 'string' && a.bundleName ? idOf(a.bundleName) ?? null : (parent ? parent.owner : '');
    const key = id && owner !== null ? JSON.stringify([owner, id]) : undefined;
    const area = box(a.bounds);
    const on = visible && !absent(a.visible);
    const row = {
      ordinal: elements.length, parent, id, key, owner, type, depth,
      area: on && area && area[2] <= width && area[3] <= height ? area : undefined,
      flags: states.map(k => truth(a[k] ?? node[k]) ? 1 : absent(a[k] ?? node[k]) ? 0 : -1),
      content: labels.map(k => typeof a[k] === 'string' ? a[k] : null),
    };
    elements.push(row);
    if (key) add(ids, key, row);
    if (node.children == null) continue;
    if (!Array.isArray(node.children) || node.children.length + elements.length + stack.length > 20000) return;
    for (let n = node.children.length - 1; n >= 0; --n) stack.push({ node: node.children[n], parent: row, depth: depth + 1, visible: on });
  }
  for (const row of elements) {
    if (!row.key || ids.get(row.key)) continue;
    for (let p = row.parent; p && p.owner === row.owner; p = p.parent) {
      if (p.key && ids.get(p.key) === p) {
        row.scope = p.id;
        row.scopedKey = JSON.stringify([p.key, row.key]);
        add(scoped, row.scopedKey, row);
        break;
      }
    }
  }
  return { width, height, elements, ids, scoped };
}

function findChanges(frame, other, before) {
  const rows = [];
  let ambiguous = 0;
  for (const node of frame.elements) {
    if (!node.area || !node.depth) continue;
    const row = {
      index: node.ordinal, depth: node.depth, type: node.type, id: node.id, scope: node.scope,
      bounds: node.area, actionable: node.flags[4] === 1, changes: [],
    };
    rows.push(row);
    if (!other || !node.key) continue;
    const single = frame.ids.get(node.key) === node;
    const scoped = node.scopedKey && frame.scoped.get(node.scopedKey) === node;
    const peer = single ? other.ids.get(node.key) : scoped ? other.scoped.get(node.scopedKey) : null;
    if (!peer) {
      if (single && !other.ids.has(node.key)) row.changes.push(before ? '消失' : '新增');
      else ambiguous++;
      continue;
    }
    if (!peer.area) { row.changes.push(before ? '移出画面' : '进入画面'); continue; }
    row.peer = peer.ordinal;
    if (node.type !== peer.type) row.changes.push('类型');
    if (node.area.some((n, i) => n !== peer.area[i])) row.changes.push('位置或大小');
    if (node.flags.some((n, i) => n !== peer.flags[i])) row.changes.push('状态');
    if (node.content.some((n, i) => n !== peer.content[i])) row.changes.push('文字');
  }
  const changed = rows.filter(row => row.changes.length).length;
  const priority = row => row.changes.length ? 0 : row.id ? 1 : row.actionable ? 2 : 3;
  const selected = rows.length <= maxListed ? rows :
    rows.sort((a, b) => priority(a) - priority(b)).slice(0, maxListed).sort((a, b) => a.index - b.index);
  return { width: frame.width, height: frame.height, changed, ambiguous, count: rows.length, rows: selected };
}

function instant(value) {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) return Date.parse(value);
}

// The UI and the portable report must agree on what belongs to a step.
// Both callers obtain the line from the verified source snapshot and the
// duration from the matched stepStarted / stepFinished events.
export async function recordedLayout(entry, event, line, elapsedMs, result, read) {
  if (!Array.isArray(entry?.evidence) || !entry.evidence.some(e => e?.kind === 'hierarchy' && e.phase === 'before')) return;
  const source = entry.source;
  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0 ||
      !entry.stepId || event?.event !== 'stepFinished' || event.stepId !== entry.stepId ||
      !source || !Number.isSafeInteger(event.commandIndex) || event.commandIndex !== source.commandIndex ||
      !source.commandName || event.commandName !== source.commandName ||
      !/^[0-9a-f]{64}$/.test(event.sourceSha256) || event.sourcePath !== source.flow ||
      source.flow !== `sources/${event.sourceSha256}.yaml`) return;
  const failed = event.outcome === 'Failed';
  if (failed ? entry.status !== 'failed' : entry.status !== 'passed' || event.outcome !== 'Completed') return;
  const expected = failed ? 'failure' : 'after';
  if (entry.evidence.some(e => e?.kind === 'hierarchy' && e.state === 'available' &&
      e.phase !== 'before' && e.phase !== expected)) return { incomplete: true };
  return stepLayout(entry.evidence, event.executionSequence, result, read);
}

// The default screenshot, a golden image and a takeScreenshot output can
// coexist on the same step. Only pair the collector's exact sibling paths.
export async function stepLayout(evidence, sequence, result, read) {
  if (!Array.isArray(evidence) || !Number.isSafeInteger(sequence) || sequence < 0 ||
      !evidence.some(e => e?.kind === 'hierarchy' && e.phase === 'before')) return;
  const start = instant(result.startedAt), end = instant(result.endedAt);
  const missing = { incomplete: true };
  const timeOf = item => {
    const time = instant(item?.capturedAt);
    if (time >= start && time <= end) return time;
  };
  const matches = evidence.filter(item => item?.kind === 'hierarchy' && item.state === 'available');
  const attached = async item => {
    if (typeof item?.sha256 !== 'string' || !/^[\da-f]{64}$/.test(item.sha256)) return;
    const bytes = await read(item.path, item.sha256, limit);
    if (bytes && bytes.length <= limit && digest(bytes) === item.sha256) return bytes;
  };
  async function frame(before) {
    const items = matches.filter(e => before ? e.phase === 'before' : (e.phase === 'after' || e.phase === 'failure'));
    if (items.length !== 1) return;
    const [item] = items, at = timeOf(item);
    const match = typeof item.path === 'string' &&
      /^(flows\/[^\\\x00-\x1f]+\/)screen-hierarchy\/(step-(\d{3,9})(?:-[^/\\\x00-\x1f]+)?)\.json$/.exec(item.path);
    if (!match || at === undefined || match[1].split('/').some(part => part === '..' || part === '.') ||
        match[3] !== String(sequence + 1).padStart(3, '0') || before && !match[2].endsWith('-before')) return;
    const tree = parseTree(await attached(item));
    if (!tree) return;
    const imagePath = match[1] + 'screenshots/' + match[2] + '.png';
    const shots = evidence.filter(e => e?.kind === 'screenshot' && e.phase === item.phase && e.path === imagePath && e.state === 'available');
    const shot = shots.length === 1 && shots[0];
    const captured = timeOf(shot);
    const bytes = captured !== undefined ? await attached(shot) : undefined;
    const aligned = bytes?.length >= 24 && bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
      bytes.readUInt32BE(16) === tree.width && bytes.readUInt32BE(20) === tree.height;
    return { tree, at, phase: item.phase, stem: match[1] + (before ? match[2].slice(0, -7) : match[2]),
      shotAt: aligned ? captured : undefined, imageHash: aligned ? shot.sha256 : undefined };
  }
  const first = await frame(true);
  const last = await frame(false);
  if (!first && !last) return missing;
  if (first && last && (first.stem !== last.stem || Math.max(first.at, first.shotAt ?? 0) > Math.min(last.at, last.shotAt ?? Infinity))) return missing;
  function summary(sample, peer, before) {
    if (!sample) return;
    const { at, phase, shotAt, imageHash } = sample;
    return { ...findChanges(sample.tree, peer?.tree, before), at, phase, shotAt, imageHash };
  }
  return { incomplete: !first?.imageHash || !last?.imageHash,
    before: summary(first, last, true), after: summary(last, first, false) };
}
