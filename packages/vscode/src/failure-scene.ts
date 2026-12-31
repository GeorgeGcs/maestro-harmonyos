import { object } from './protocol';
import { LayoutSummary, reviewedSelector, reviewLayout } from './layout-review';

type Row = Record<string, unknown>;
type ReadArtifact = (path: string, sha256: string, kind: 'screenshot' | 'hierarchy') => Promise<Buffer | undefined>;
interface SceneSample {
  sequence: number;
  layout?: LayoutSummary;
  layoutAt?: number;
  shotAt?: number;
  image?: string;
  unverified?: boolean;
}
export interface FailureScene {
  field?: 'id' | 'text';
  timeoutMs?: number;
  previous?: SceneSample;
  failed: SceneSample;
}

function millis(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) return;
  const time = Date.parse(value);
  if (Number.isSafeInteger(time)) return time;
}

function artifacts(entry: Row, phase: string): Row[] {
  if (!Array.isArray(entry.evidence)) return [];
  return entry.evidence.filter(object).filter(item =>
    item.phase === phase && item.state === 'available' &&
    (item.kind === 'screenshot' || item.kind === 'hierarchy') &&
    // Expected and diff images are not device frames.
    !(typeof item.path === 'string' && /(?:^|\/)assert-screenshot\//.test(item.path)));
}

function sameSource(entry: Row, step: Row) {
  return object(entry.source) && entry.source.flow === step.sourcePath &&
    entry.source.commandIndex === step.commandIndex && entry.source.commandName === step.commandName;
}

// A retry frame identifies one invocation of one retry command. Field order in
// JSON is irrelevant. Missing identifiers are not evidence of the same retry.
function sameBranch(a: Row, b: Row): boolean {
  const left = a.retryContext, right = b.retryContext;
  return a.sourcePath === b.sourcePath && a.sourceSha256 === b.sourceSha256 &&
    typeof a.sourceIdentity === 'string' && !!a.sourceIdentity && a.sourceIdentity === b.sourceIdentity &&
    a.parentExecutionSequence !== undefined && a.parentExecutionSequence === b.parentExecutionSequence &&
    a.flowScopeOwner === b.flowScopeOwner && Array.isArray(left) && Array.isArray(right) &&
    left.length === right.length && left.every((frame, i) => {
      const other = right[i];
      return object(frame) && object(other) && Number.isSafeInteger(frame.tryNo) &&
        Number(frame.tryNo) >= 1 && frame.tryNo === other.tryNo &&
        typeof frame.retryInvocationId === 'string' && !!frame.retryInvocationId &&
        frame.retryInvocationId === other.retryInvocationId && typeof frame.retryCommandStepId === 'string' &&
        !!frame.retryCommandStepId && frame.retryCommandStepId === other.retryCommandStepId;
    });
}

function pairedStart(events: Row[], end: Row): number | undefined {
  const started = events.filter(event => event.event === 'stepStarted' && event.stepId === end.stepId);
  const start = started[0];
  if (started.length === 1 && typeof start.sequence === 'number' && Number.isSafeInteger(end.executionSequence) &&
      start.sequence < Number(end.sequence) && start.executionSequence === end.executionSequence &&
      start.commandName === end.commandName && start.commandIndex === end.commandIndex &&
      start.sourceOffset === end.sourceOffset && sameBranch(start, end)) return start.sequence;
}

function previousSample(events: Row[], entries: Row[], step: Row, current: Row, start: number) {
  const own = artifacts(current, 'before');
  if (own.length) return { event: step, items: own };
  // A source line can run repeatedly. Only look back in this invocation and retry branch.
  const candidates = new Map<unknown, Row | undefined>();
  for (const row of entries) candidates.set(row.stepId, candidates.has(row.stepId) ? undefined : row);
  for (let i = start - 1; i >= 0; --i) {
    const event = events[i];
    if (event.event !== 'stepFinished' || event.outcome !== 'Completed' ||
        typeof event.executionSequence !== 'number' || event.executionSequence >= Number(step.executionSequence) ||
        typeof event.stepId !== 'string' || !event.stepId || !sameBranch(event, step)) continue;
    const match = candidates.get(event.stepId);
    if (!match || !sameSource(match, event) || match.status !== 'passed') continue;
    const items = artifacts(match, 'after');
    if (!items.length) continue;
    if (pairedStart(events, event) === undefined ||
        events.filter(e => e.stepId === event.stepId && (e.event === 'stepFinished' || e.event === 'stepInterrupted')).length !== 1) return;
    return { event, items };
  }
}

export async function failureScene(
  result: Row, entries: unknown[], records: unknown[], step: Row, yaml: string, read: ReadArtifact,
): Promise<FailureScene | undefined> {
  const events = records.filter(object);
  const terminal = events.at(-1);
  if (result.status !== 'failed' || result.failedStepId !== step.stepId || step.outcome !== 'Failed' || step.event !== 'stepFinished' ||
      typeof step.stepId !== 'string' || !step.stepId || !Number.isSafeInteger(step.executionSequence) ||
      Number(step.executionSequence) < 0 || typeof step.sequence !== 'number' || events[step.sequence] !== step ||
      typeof step.sourceOffset !== 'number' || !Number.isSafeInteger(step.sourceOffset) ||
      typeof step.flowExecutionId !== 'string' || !step.flowExecutionId ||
      events.length !== records.length || terminal?.event !== 'traceCompleted' ||
      terminal.expectedEventCount !== events.length || events.some((e, i) =>
        e.flowExecutionId !== step.flowExecutionId || e.sequence !== i)) return;
  const startIndex = pairedStart(events, step);
  if (startIndex === undefined) return;
  const rows = entries.filter(object);
  const target = rows.filter(e => e.stepId === step.stepId);
  if (target.length !== 1 || target[0].status !== 'failed' || !sameSource(target[0], step)) return;
  const selector = reviewedSelector(yaml, step.sourceOffset);
  const start = millis(result.startedAt), end = millis(result.endedAt);

  async function sample(event: Row, items: Row[], previous: boolean): Promise<SceneSample> {
    const summary: SceneSample = { sequence: Number(event.executionSequence) };
    for (const kind of ['hierarchy', 'screenshot'] as const) {
      const candidates = items.filter(e => e.kind === kind);
      if (!candidates.length) continue;
      const item = candidates[0], at = millis(item.capturedAt);
      if (candidates.length !== 1 || typeof item.path !== 'string' || typeof item.sha256 !== 'string' ||
          !/^[a-f0-9]{64}$/.test(item.sha256) || at === undefined || start === undefined || end === undefined ||
          at < start || at > end || !(kind === 'hierarchy' ? /\.json$/i : /\.(png|jpe?g)$/i).test(item.path)) {
        summary.unverified = true;
        continue;
      }
      const bytes = await read(item.path, item.sha256, kind).catch(() => undefined);
      if (!bytes) { summary.unverified = true; continue; }
      if (kind === 'hierarchy') {
        const layout = reviewLayout(bytes, selector);
        if (!layout) { summary.unverified = true; continue; }
        summary.layoutAt = at;
        summary.layout = layout;
      } else {
        const magic = bytes.subarray(0, 8).toString('hex');
        const mime = magic === '89504e470d0a1a0a' ? 'png' : magic.startsWith('ffd8ff') ? 'jpeg' : undefined;
        if (!mime) { summary.unverified = true; continue; }
        summary.shotAt = at;
        // The failed frame already travels in stepImages. Do not send a second copy.
        if (previous) summary.image = `data:image/${mime};base64,${bytes.toString('base64')}`;
      }
    }
    return summary;
  }

  const failed = await sample(step, artifacts(target[0], 'failure'), false);
  const before = previousSample(events, rows, step, target[0], startIndex);
  let previous = before && await sample(before.event, before.items, true);
  if (previous) {
    const latest = Math.max(previous.shotAt ?? 0, previous.layoutAt ?? 0);
    const earliest = Math.min(failed.shotAt ?? Infinity, failed.layoutAt ?? Infinity);
    if (latest > earliest) previous = { sequence: previous.sequence, unverified: true };
  }
  return { field: selector?.field, timeoutMs: selector?.timeoutMs, previous, failed };
}
