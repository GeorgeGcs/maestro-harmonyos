import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { runFlow, ReplayAttempt, ReplayInput, ToolSettings } from './launcher';
import { Connection, object } from './protocol';
import type { FlowDebug } from './flow-debug';
import { LiveTrace, readPreview, RunProgress } from './live-trace';
import { boundedRead, localFile, record } from './replay-evidence';

export interface RunRequest { root: string; tools: ToolSettings; connection: Connection; input: ReplayInput }
export type RunStatus = '正在启动' | '正在执行' | '正在停止' | '通过' | '失败' | '已停止' | '结果未确认';

const startupStopGraceMs = 5_000;
const runningStopGraceMs = 45_000;

function matchesAttempt(data: Record<string, unknown> | undefined, attempt: ReplayAttempt, deviceId: string): data is Record<string, unknown> {
  return data?.runId === path.basename(path.dirname(attempt.attemptDir)) &&
    data.attemptId === attempt.attemptId && data.deviceId === deviceId;
}

// The offline checker can block before device discovery. Its receipt never proves device release.
async function verifiedNotStarted(attempt: ReplayAttempt, data: Record<string, unknown>): Promise<boolean> {
  if (data.status !== 'blocked' || data.effects !== 'none' || data.startedAt !== null ||
      data.failedStepId !== null || data.sessionId !== null || !object(data.cleanup) ||
      data.cleanup.state !== 'complete' || !Array.isArray(data.cleanup.errors) || data.cleanup.errors.length ||
      await localFile(attempt.agent, `${attempt.attemptId}.interactive`)) return false;
  const file = await localFile(attempt.agent, `${attempt.attemptId}.not-started`);
  if (!file) return false;
  const expected = Buffer.from(attempt.attemptId, 'utf8');
  return boundedRead(file, expected.length).then(bytes => bytes.equals(expected), () => false);
}

export class InteractiveRun {
  readonly viewId = randomUUID();
  get frameUpdatedAt(): number | undefined { return this.frame ? this.frameVersion : undefined; }
  status: RunStatus = '正在启动';
  progress: RunProgress = { flows: [], steps: [] };
  canStop = false;
  releaseConfirmed = false;
  notStarted = false;
  previewEnabled = false;
  frame?: string;
  failure?: string;
  failureReason?: string;
  attempt?: ReplayAttempt;
  private frameVersion?: number;
  private trace?: LiveTrace;
  private stopping = false;
  private monitor?: Promise<void>;
  private previewControl: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private stopDeadline?: NodeJS.Timeout;
  private spawned = false;
  private observedSession = false;
  private readonly startup = new AbortController();

  constructor(readonly request: RunRequest, private readonly change: () => void,
    private readonly log: (text: string) => void, private readonly visible: () => boolean,
    readonly debug?: FlowDebug) {}

  get active(): boolean { return this.status === '正在启动' || this.status === '正在执行' || this.status === '正在停止'; }

  async canReuseDevice(): Promise<boolean> {
    if (this.active) return false;
    if (this.releaseConfirmed) return true;
    if (!this.notStarted || !this.attempt) return false;
    const data = await record(this.attempt.attemptDir, 'result.json', 'runResult').catch(() => undefined);
    this.notStarted = matchesAttempt(data, this.attempt, this.request.connection.deviceId) &&
      await verifiedNotStarted(this.attempt, data);
    return this.notStarted;
  }

  private async released(data: Record<string, unknown>, attempt: ReplayAttempt): Promise<boolean> {
    if (!object(data.cleanup) || data.cleanup.state !== 'complete' || !Array.isArray(data.cleanup.errors) || data.cleanup.errors.length) return false;
    const file = await localFile(attempt.agent, attempt.attemptId + '.released');
    return !!file && await boundedRead(file, 0).then(bytes => bytes.length === 0, () => false);
  }

  async canRepeat(): Promise<boolean> {
    if (this.status === '结果未确认') return false;
    if (!await this.canReuseDevice()) return false;
    if (!this.attempt || this.notStarted) return true;
    const data = await record(this.attempt.attemptDir, 'result.json', 'runResult').catch(() => undefined);
    return matchesAttempt(data, this.attempt, this.request.connection.deviceId) &&
      ((this.status === '通过' && data.status === 'passed') || (this.status === '失败' && data.status === 'failed') ||
        (this.status === '已停止' && data.status === 'cancelled')) && await this.released(data, this.attempt);
  }

  async execute(verifyBeforeLaunch?: (signal: AbortSignal) => Promise<void>): Promise<void> {
    try {
      const { root, tools, connection, input } = this.request;
      const channel = await this.debug?.listen();
      const result = await runFlow(root, tools, connection, input, this.log, process => {
        if (process?.pid) {
          this.spawned = true;
          if (!this.stopping) this.status = '正在执行';
        }
        this.change();
      }, this.startup.signal, async attempt => {
        this.attempt = attempt;
        this.trace = new LiveTrace(attempt.attemptDir);
        this.timer = setInterval(() => { void this.poll(); }, 300);
        await this.syncPreview();
        await verifyBeforeLaunch?.(this.startup.signal);
      }, channel);
      if (this.timer) clearInterval(this.timer);
      await this.monitor;
      await this.poll();
      this.progress = this.trace!.snapshot(true);
      const attempt = this.attempt!;
      const data = await record(attempt.attemptDir, 'result.json', 'runResult');
      const matching = matchesAttempt(data, attempt, connection.deviceId);
      this.releaseConfirmed = matching && await this.released(data, attempt);
      this.notStarted = matching && !this.releaseConfirmed && !this.observedSession && await verifiedNotStarted(attempt, data);
      this.failure = matching && typeof data.failedStepId === 'string' ? this.trace!.failureStep(data.failedStepId) : undefined;
      if (matching && object(data.error) && typeof data.error.message === 'string') {
        this.failureReason = data.error.message.slice(0, 1200);
      }
      if (!matching) this.status = '结果未确认';
      else if (data.status === 'cancelled' && result.exitCode === 1) this.status = '已停止';
      else if (data.status === 'passed' && result.exitCode === 0) this.status = '通过';
      else if (data.status === 'failed' && result.exitCode === 1 || data.status === 'blocked') this.status = '失败';
      else this.status = '结果未确认';
      if (this.debug?.failureReason) this.failureReason = this.debug.failureReason;
      else if (this.debug?.targetPending && this.status === '通过') {
        this.failureReason = '本次运行已结束，未到达所选步骤。';
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.releaseConfirmed = !this.spawned;
      if (this.spawned) {
        this.status = '结果未确认';
        this.failureReason = message;
      } else if (this.startup.signal.aborted) this.status = '已停止';
      else {
        this.status = '失败';
        this.failureReason = message;
      }
      this.log(`${message}\n`);
    } finally {
      this.debug?.dispose();
      if (this.timer) clearInterval(this.timer);
      if (this.stopDeadline) clearTimeout(this.stopDeadline);
      this.canStop = false;
      await this.syncPreview().catch(() => undefined);
      if (!this.spawned) this.attempt = undefined;
      this.change();
    }
  }

  async stop(): Promise<void> {
    if (!this.active || this.stopping) return;
    const starting = this.status === '正在启动';
    this.stopping = true;
    this.status = '正在停止';
    this.debug?.stop();
    this.change();
    if (starting) this.startup.abort();
    else if (this.attempt) {
      const readyAtStop = this.canStop;
      const expire = () => {
        if (this.active) this.startup.abort(new Error('等待回放停止超时，设备释放未确认。'));
      };
      this.stopDeadline = setTimeout(() => {
        if (!this.active) return;
        // Initialization may complete while a stop is pending. Keep a bounded grace period in that case too.
        if (!readyAtStop && this.canStop) this.stopDeadline = setTimeout(expire, runningStopGraceMs - startupStopGraceMs);
        else expire();
      }, readyAtStop ? runningStopGraceMs : startupStopGraceMs);
      await this.createControl('stop').catch(error => {
        this.log(`写入停止请求失败（${error instanceof Error ? error.message : error}）。\n`);
      });
    }
  }

  async syncPreview(): Promise<void> {
    const attempt = this.attempt;
    if (!attempt) return;
    const update = this.previewControl.then(async () => {
      if (this.active && !this.stopping && this.previewEnabled && this.visible()) await this.createControl('preview');
      else await fs.unlink(path.join(attempt.agent, `${attempt.attemptId}.preview`)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    });
    this.previewControl = update.catch(() => undefined);
    await update;
  }

  private async createControl(type: 'stop' | 'preview'): Promise<void> {
    const attempt = this.attempt!;
    await fs.writeFile(path.join(attempt.agent, `${attempt.attemptId}.${type}`), '', { flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }

  private poll(): Promise<void> {
    if (this.monitor) return this.monitor;
    this.monitor = this.readProgress().catch(error => {
      this.log(`读取运行进度失败：${error instanceof Error ? error.message : String(error)}\n`);
    }).finally(() => { this.monitor = undefined; });
    return this.monitor;
  }

  private async readProgress(): Promise<void> {
    const attempt = this.attempt!;
    const progress = await this.trace!.read();
    const available = this.active && !!await localFile(attempt.agent, `${attempt.attemptId}.interactive`);
    if (available || progress.flows.length || progress.steps.length) this.observedSession = true;
    const changed = available !== this.canStop || JSON.stringify(this.progress) !== JSON.stringify(progress);
    this.progress = progress;
    this.canStop = available;
    if (this.previewEnabled && this.visible()) {
      const info = await fs.stat(path.join(attempt.agent, `${attempt.attemptId}.png`)).catch(() => undefined);
      if (info && info.mtimeMs !== this.frameVersion) {
        this.frame = await readPreview(attempt.agent, attempt.attemptId);
        this.frameVersion = info.mtimeMs;
        this.change();
        return;
      }
    }
    if (changed) this.change();
  }
}
