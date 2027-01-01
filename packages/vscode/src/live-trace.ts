import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { object } from './protocol';
import { boundedRead, localFile, readRange } from './replay-evidence';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{64}$/;
const headerBytes = 512;
const cursorBytes = 64;

export interface StepSource { identity: string; snapshot: string; sha256: string; offset: number }
export interface LiveStep {
  id: string; sequence: number; command: string; source?: StepSource; elapsedMs?: number;
  state: string; child?: string; tryNo?: number; parent?: number; depth: number;
}
interface Flow {
  id: string; name: string; state: string; nextEvent: number;
  steps: Map<number, LiveStep>;
}
interface TraceCursor {
  fileId: string; offset: number; flow?: Flow; partial: Buffer[]; partialLength: number; invalid?: boolean;
  header: Buffer; tail: Buffer;
}

async function* traceLines(handle: fs.FileHandle, cursor: TraceCursor, end: number): AsyncGenerator<string> {
  while (cursor.offset < end) {
    const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, end - cursor.offset));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, cursor.offset);
    if (!bytesRead) return;
    cursor.offset += bytesRead;
    const data = chunk.subarray(0, bytesRead);
    if (cursor.header.length < headerBytes) {
      cursor.header = Buffer.concat([cursor.header, data.subarray(0, headerBytes - cursor.header.length)]);
    }
    cursor.tail = data.length >= cursorBytes
      ? Buffer.from(data.subarray(-cursorBytes))
      : Buffer.concat([cursor.tail.subarray(Math.max(0, cursor.tail.length + data.length - cursorBytes)), data]);
    for (let start = 0; start < bytesRead;) {
      const newline = data.indexOf(10, start);
      const fragment = data.subarray(start, newline < 0 ? bytesRead : newline);
      cursor.partialLength += fragment.length;
      if (cursor.partialLength > 4 * 1024 * 1024) {
        cursor.invalid = true;
        cursor.partial = [];
        if (cursor.flow) cursor.flow.state = '运行轨迹不完整';
        throw new Error('运行轨迹单行超过 4 MiB。');
      }
      if (fragment.length) cursor.partial.push(fragment);
      if (newline < 0) break;
      const line = Buffer.concat(cursor.partial, cursor.partialLength).toString('utf8');
      cursor.partial = [];
      cursor.partialLength = 0;
      yield line;
      start = newline + 1;
    }
  }
}

export interface RunProgress {
  flows: { name: string; state: string; subflows: LiveStep[] }[];
  current?: LiveStep;
  steps: LiveStep[];
  limited?: boolean;
}

export class LiveTrace {
  private readonly files = new Map<string, TraceCursor>();
  private readonly flows = new Map<string, Flow>();
  private readonly recent: LiveStep[] = [];
  private readonly running = new Set<LiveStep>();
  private readonly startedAt = new WeakMap<LiveStep, number>();

  constructor(private readonly attempt: string) {}

  failureStep(reported: string): string {
    for (const flow of this.flows.values()) {
      const steps = [...flow.steps.values()];
      const owner = steps.find(step => step.id === reported);
      if (!owner) continue;
      for (const step of steps.filter(step => step.state === '失败' && step.source).reverse()) {
        let ancestor = step.parent;
        while (ancestor !== undefined && ancestor < step.sequence) {
          if (ancestor === owner.sequence) return step.id;
          const parent = flow.steps.get(ancestor)?.parent;
          ancestor = parent !== undefined && parent < ancestor ? parent : undefined;
        }
      }
    }
    return reported;
  }

  // These records have already been paired, bounded and digest-checked by reviewRun.
  loadSealed(id: string, name: string, events: unknown[]): void {
    if (this.flows.has(id)) throw new Error('同一执行记录出现多次。');
    const flow: Flow = { id, name: path.basename(name), state: '运行中', nextEvent: 0, steps: new Map() };
    this.flows.set(id, flow);
    for (const event of events) if (object(event)) this.event(flow,event);
  }

  async read(): Promise<RunProgress> {
    const paths = await this.findTraces(path.join(this.attempt, 'flows'), 0);
    // Several completed suite members can first appear in one poll, in directory-name order.
    const newFiles = await Promise.all(paths.filter(file => !this.files.has(file)).map(async file =>
      ({ file, created: (await fs.stat(file)).birthtimeMs })));
    const ordered = paths.filter(file => this.files.has(file)).concat(newFiles.sort((a, b) => a.created - b.created).map(entry => entry.file));
    for (const file of ordered) {
      const handle = await fs.open(file, 'r');
      try {
        const stats = await handle.stat();
        const fileId = `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`;
        let cursor = this.files.get(file);
        // A writer can truncate and regrow the same file before the next poll.
        if (cursor && (cursor.fileId !== fileId || stats.size < cursor.offset ||
            !cursor.header.equals(await readRange(handle, 0, cursor.header.length)) ||
            !cursor.tail.equals(await readRange(handle, cursor.offset - cursor.tail.length, cursor.tail.length)))) {
          if (cursor.flow) {
            this.flows.delete(cursor.flow.id);
            const retired = new Set(cursor.flow.steps.values());
            for (const step of retired) this.running.delete(step);
            const kept = this.recent.filter(step => !retired.has(step));
            this.recent.splice(0, this.recent.length, ...kept);
          }
          cursor = undefined;
        }
        if (!cursor) {
          cursor = { fileId, offset: 0, partial: [], partialLength: 0, header: Buffer.alloc(0), tail: Buffer.alloc(0) };
          this.files.set(file, cursor);
        }
        if (cursor.invalid) continue;
        for await (const line of traceLines(handle, cursor, stats.size)) {
          try {
            const event: unknown = JSON.parse(line);
            if (!object(event)) continue;
            if (event.event === 'traceStarted' && !cursor.flow) {
              const id = event.flowExecutionId;
              if (event.protocol !== 'maestro.harmonyos.retry-trace' || event.schemaVersion !== 2 ||
                  event.attemptId !== path.basename(this.attempt) || event.runId !== path.basename(path.dirname(this.attempt)) ||
                  typeof id !== 'string' || !uuid.test(id) || this.flows.has(id) || typeof event.flowPath !== 'string') continue;
              cursor.flow = { id, name: path.basename(event.flowPath), state: '运行中', nextEvent: 0, steps: new Map() };
              this.flows.set(id, cursor.flow);
            } else if (cursor.flow && event.flowExecutionId === cursor.flow.id && event.sequence === cursor.flow.nextEvent) {
              cursor.flow.nextEvent++;
              this.event(cursor.flow, event);
            }
          } catch { /* Ignore malformed data, including the trailing empty line. */ }
        }
      } finally { await handle.close(); }
    }
    return this.snapshot(false);
  }

  snapshot(sealed: boolean): RunProgress {
    const flows = [...this.flows.values()];
    const total = flows.reduce((n, flow) => n + flow.steps.size, 0);
    const extended = sealed && total <= 4096;
    // The live list stays small. Once sealed, use actual executions (including
    // repeated source lines) and keep a bounded fallback for oversized suites.
    const all = extended ? flows.flatMap(flow => [...flow.steps.values()]).reverse() : this.recent;
    const current = [...this.running].reverse().find(step => step.source);
    return {
      flows: flows.map(flow => ({ name: flow.name, state: flow.state,
        subflows: [...flow.steps.values()].filter(step => step.command === 'RunFlowCommand').slice(-12).map(step => ({ ...step })) })).slice(-8),
      current: current && { ...current },
      steps: all.map(step => ({ ...step })),
      ...(sealed && { limited: total > all.length }),
    };
  }

  private event(flow: Flow, event: Record<string, unknown>): void {
    if (event.event === 'flowFinished') {
      for (const step of flow.steps.values()) this.running.delete(step);
      flow.state = event.success === true ? '通过' : event.success === false ? '失败' : '已结束';
      return;
    }
    const sequence = event.executionSequence;
    const id = event.stepId;
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0 ||
        typeof id !== 'string' || !uuid.test(id)) return;
    if (event.event === 'stepStarted' && typeof event.commandName === 'string') {
      const parent = typeof event.parentExecutionSequence === 'number' ? flow.steps.get(event.parentExecutionSequence) : undefined;
      const frames = Array.isArray(event.retryContext) ? event.retryContext : [];
      const retry = frames.at(-1);
      const source = this.source(event);
      const step: LiveStep = { id, sequence, command: event.commandName, source, state: '运行中',
        tryNo: object(retry) && typeof retry.tryNo === 'number' ? retry.tryNo : undefined,
        parent: parent?.sequence, depth: parent ? parent.depth + 1 : 0 };
      const owner = typeof event.flowScopeOwner === 'number' ? flow.steps.get(event.flowScopeOwner) : undefined;
      if (owner?.command === 'RunFlowCommand' && source && source.identity !== owner.source?.identity) {
        owner.child ??= path.basename(source.identity);
      }
      flow.steps.set(sequence, step);
      this.running.add(step);
      if (typeof event.elapsedNanos === 'number' && Number.isSafeInteger(event.elapsedNanos) && event.elapsedNanos >= 0) {
        this.startedAt.set(step, event.elapsedNanos);
      }
      this.recent.unshift(step);
      if (this.recent.length > 200) this.recent.pop();
    } else {
      const step = flow.steps.get(sequence);
      if (step?.id !== id) return;
      if (event.event === 'stepInterrupted' || event.event === 'stepFinished') {
        this.running.delete(step);
        const start = this.startedAt.get(step);
        if (start !== undefined && typeof event.elapsedNanos === 'number' &&
            Number.isSafeInteger(event.elapsedNanos) && event.elapsedNanos >= start) {
          step.elapsedMs = Math.round((event.elapsedNanos - start) / 1e6);
          this.startedAt.delete(step);
        }
      }
      if (event.event === 'stepInterrupted') step.state = '已中断';
      if (event.event === 'stepFinished') {
        step.state = event.outcome === 'Failed' ? '失败' : event.outcome === 'Completed' ? '通过' : '跳过';
      }
    }
  }

  private source(event: Record<string, unknown>): StepSource | undefined {
    const { sourceIdentity, sourcePath, sourceSha256, sourceOffset } = event;
    if (typeof sourceIdentity === 'string' && path.isAbsolute(sourceIdentity) &&
        typeof sourceSha256 === 'string' && sha.test(sourceSha256) && sourcePath === `sources/${sourceSha256}.yaml` &&
        typeof sourceOffset === 'number' && Number.isSafeInteger(sourceOffset) && sourceOffset >= 0) {
      return { identity: sourceIdentity, snapshot: sourcePath, sha256: sourceSha256, offset: sourceOffset };
    }
  }

  private async findTraces(directory: string, depth: number): Promise<string[]> {
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    const traces = entries.filter(entry => entry.isFile() && entry.name === 'retry-trace.jsonl').map(entry => path.join(directory, entry.name));
    if (depth >= 3) return traces;
    for (const entry of entries) {
      if (entry.isDirectory()) traces.push(...await this.findTraces(path.join(directory, entry.name), depth + 1));
    }
    return traces;
  }
}

export async function sourceSnapshot(attempt: string, source: StepSource): Promise<string | undefined> {
  return localFile(attempt, source.snapshot);
}

export async function readPreview(directory: string, attemptId: string): Promise<string | undefined> {
  const file = await localFile(directory, `${attemptId}.png`);
  if (!file) return;
  const bytes = await boundedRead(file, 4 * 1024 * 1024);
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return bytes.toString('base64');
}
