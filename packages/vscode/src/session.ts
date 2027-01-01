import { Action, Connection, Snapshot, Transport, composeFlow, object, parseSnapshot, readHealth, scopedParent, selectorSources, SelectorSource, validateAction } from './protocol';
import { AssertionHint, groupRepeatedSteps, Page, pageChange, recordingPage } from './recording-assist';
import { readSelectorPreview } from './selector-preview';
import { ReplayFailure } from './replay-evidence';

export interface SessionState {
  connected: boolean; busy: boolean; snapshot: Snapshot | null; steps: string[];
  appId: string; message: string; artifactsDir: string | null;
  replayFailure?: ReplayFailure;
  suggestion?: AssertionHint; groupRepeated: boolean;
}
export class OperationStopped extends Error { constructor() { super('任务已停止。'); this.name = 'OperationStopped'; } }
interface Operation { signal: AbortSignal; current(): boolean; check(error?: unknown): void }

export class RecorderSession {
  readonly state: SessionState = { connected: false, busy: false, snapshot: null, steps: [], groupRepeated: false, appId: '', message: '连接设备后开始录制。', artifactsDir: null };
  connection: Connection | undefined;
  private transport: Transport | undefined;
  private unsubscribe: (() => void) | undefined;
  private generation = 0;
  private readonly groupBreaks = new Set<number>();
  private cancellation: AbortController | undefined;
  private stopping?: Promise<void>;
  constructor(private readonly changed: (state: SessionState) => void, private readonly lateError = (_error: unknown) => {}) {}

  async connect(transport: Transport, connection: Connection): Promise<void> {
    await this.perform(async operation => {
      if (this.state.connected) throw new Error('请先断开当前设备。');
      if (this.state.steps.length && this.state.appId !== connection.appId) throw new Error('切换应用前请先保存并新建流程。');
      this.unsubscribe?.();
      this.transport = transport;
      this.unsubscribe = transport.onTerminated?.(error => this.terminated(transport, error));
      operation.check();
      const result = await transport.request('connect', connection);
      operation.check();
      if (!object(result) || result.deviceId !== connection.deviceId || result.appId !== connection.appId) throw new Error('连接结果与所选应用或设备不一致。');
      this.groupBreaks.add(this.state.steps.length);
      this.connection = connection;
      this.state.connected = true;
      this.state.appId = connection.appId;
      this.state.artifactsDir = connection.artifactsDir;
      this.state.message = '设备已连接。请启动应用或选择控件。';
      await this.refreshAfterSuccess('设备已连接', operation);
    });
  }

  async refresh(): Promise<void> {
    await this.perform(async operation => {
      this.ensureConnected();
      this.groupBreaks.add(this.state.steps.length);
      this.forgetScreen();
      const result = await this.transport!.request('snapshot');
      operation.check();
      this.state.snapshot = parseSnapshot(result);
      this.state.message = '画面已刷新。点击画面选择控件。';
    });
  }

  async watchSelector(snapshotId: unknown, nodeId: unknown, source: unknown, clear: boolean, parentNodeId?: unknown): Promise<void> {
    await this.perform(async operation => {
      this.ensureConnected();
      const screen = this.state.snapshot;
      if (!screen || screen.snapshotId !== snapshotId || screen.selectorWatchVersion !== 1 ||
          screen.selectorPreviewVersion !== 1) throw new Error('请先刷新画面，再选择要核对的定位方式。');
      if (!clear && (!screen.nodes.some(n => n.nodeId === nodeId && n.inApp === true) ||
          (parentNodeId !== undefined && !scopedParent(screen, nodeId, parentNodeId)) ||
          !selectorSources.includes(source as SelectorSource))) throw new Error('请选择当前应用中的控件和唯一的选择器。');
      const response = await this.transport!.request('watchSelector', clear
        ? { snapshotId, clear: true } : { snapshotId, nodeId, selectorSource: source, ...(parentNodeId !== undefined ? { parentNodeId } : {}) });
      operation.check();
      if (this.state.snapshot !== screen) throw new Error('画面已更新，请重新选择。');
      if (clear) {
        if (!object(response) || response.snapshotId !== snapshotId || response.cleared !== true) {
          throw new Error('无法确认已结束定位检查。');
        }
        this.state.snapshot = { ...screen, selectorHealth: undefined };
        this.state.message = '已结束定位检查。';
      } else {
        const health = readHealth(response, screen.snapshotId);
        if (health.source !== source || health.count !== 1) throw new Error('选择器与当前控件不一致。');
        this.state.snapshot = { ...screen, selectorHealth: health };
        this.state.message = '已记住当前定位。切换文案或调整列表后刷新，可比较匹配结果。';
      }
    });
  }

  async action(value: unknown): Promise<void> {
    await this.perform(async operation => {
      this.ensureConnected();
      const screen = this.state.snapshot;
      const action: Action = validateAction(value, screen);
      if (!screen) this.groupBreaks.add(this.state.steps.length);
      const previous = screen?.selectorPreviewVersion === 1 && ['tapOn', 'launchApp', 'back'].includes(action.type)
        ? recordingPage(screen.nodes) : undefined;
      this.forgetScreen();
      const result = await this.transport!.request('action', action);
      operation.check();
      if (!object(result) || typeof result.yaml !== 'string' || result.yaml.length > 65536 || !result.yaml.trimStart().startsWith('- ')) {
        throw new Error('操作已返回，但 YAML 格式无效。请检查手机；不要直接重复操作。');
      }
      this.state.steps.push(result.yaml.trimEnd());
      this.state.message = `已完成并记录第 ${this.state.steps.length} 步。`;
      this.changed(this.state);
      await this.refreshAfterSuccess('操作已完成并记入 YAML', operation);
      if (previous) await this.suggest(previous, operation);
    });
  }

  private forgetScreen(): void {
    this.state.snapshot = null;
    this.state.suggestion = undefined;
  }

  private async suggest(before: Page, operation: Operation): Promise<void> {
    const screen = this.state.snapshot;
    if (screen?.selectorPreviewVersion !== 1) return;
    const change = pageChange(before, recordingPage(screen.nodes));
    if (!change) return;
    this.groupBreaks.add(this.state.steps.length);
    // previewSelector only consults this frame, including hidden duplicates. No HDC read.
    // Limit work when the best matches are ambiguous. A hint never retries the original action.
    for (const candidate of change.candidates.slice(0, 2)) {
      const node = screen.nodes.find(n => n.nodeId === candidate.nodeId);
      if (!node) continue;
      try {
        const reply = await this.transport!.request('previewSelector', { snapshotId: screen.snapshotId, nodeId: node.nodeId });
        operation.check();
        const choice = readSelectorPreview(reply, screen, node).find(c => c.source === candidate.source && c.unique && !c.parentNodeId);
        if (!choice) continue;
        this.state.suggestion = { snapshotId: screen.snapshotId, nodeId: node.nodeId, selectorSource: candidate.source,
          reason: change.reason, yaml: `- assertVisible:\n    ${choice.yaml}` };
        return;
      } catch (error) {
        operation.check(error);
        this.state.message += ' 未能核对建议选择器，可手动选择控件。';
        return;
      }
    }
  }

  async respondToHint(snapshotId: unknown, accept: boolean): Promise<void> {
    const hint = this.state.suggestion;
    if (this.state.busy || !hint || hint.snapshotId !== snapshotId || this.state.snapshot?.snapshotId !== snapshotId) return;
    if (!accept) {
      this.state.suggestion = undefined;
      this.changed(this.state);
      return;
    }
    // Never execute YAML sent by the webview. The bridge rechecks the live layout before asserting.
    await this.action({ type: 'assertVisible', snapshotId, nodeId: hint.nodeId, selectorSource: hint.selectorSource });
  }

  setGrouping(enabled: boolean): void {
    if (this.state.busy || this.state.groupRepeated === enabled) return;
    this.state.groupRepeated = enabled;
    this.changed(this.state);
  }

  async disconnect(): Promise<void> { await this.perform(operation => this.disconnectInside(operation)); }

  get replayConnection(): Connection | undefined { return this.connection; }

  async replay(run: (connection: Connection, yaml: string, signal: AbortSignal) => Promise<ReplayFailure & { exitCode: number }>): Promise<void> {
    await this.perform(async operation => {
      if (!this.connection || !this.state.steps.length) throw new Error('请先录制至少一个步骤。');
      const yaml = this.yaml(), connection = this.connection;
      this.state.replayFailure = undefined;
      await this.disconnectInside(operation);
      operation.check();
      this.state.message = '正在回放。录制会话已断开。';
      this.changed(this.state);
      const result = await run(connection, yaml, operation.signal);
      operation.check();
      this.state.artifactsDir = result.artifactsDir;
      if (result.exitCode !== 0) this.state.replayFailure = { artifactsDir: result.artifactsDir, attemptDir: result.attemptDir };
      this.state.message = result.exitCode === 0 ? '回放通过。可重新连接继续录制。' : `回放失败（退出码 ${result.exitCode}），请查看运行日志和产物。`;
    });
  }

  private async disconnectInside(operation: Operation): Promise<void> {
    if (this.state.connected && this.transport) {
      this.forgetScreen();
      const result = await this.transport.request('disconnect');
      operation.check();
      if (!object(result) || result.disconnected !== true) throw new Error('设备会话未确认释放，不能开始回放。');
    }
    operation.check();
    const transport = this.transport;
    this.unsubscribe?.(); this.unsubscribe = undefined;
    this.state.connected = false;
    this.forgetScreen();
    this.state.message = '设备已断开；录制步骤仍保留。';
    try { await transport?.dispose(); }
    finally { if (this.transport === transport) this.transport = undefined; }
  }

  stop(discovery?: Transport): Promise<void> {
    if (this.stopping) return this.stopping;
    ++this.generation;
    this.cancellation?.abort(new OperationStopped());
    this.cancellation = undefined;
    const transport = this.transport;
    this.unsubscribe?.(); this.unsubscribe = undefined; this.transport = undefined;
    this.state.connected = false; this.state.busy = true; this.forgetScreen();
    this.state.message = '正在停止录制会话。';
    // The device picker can already own a bridge before connect hands it to the session.
    const stopping = this.stopping = Promise.resolve().then(async () => {
      try {
        const results = await Promise.allSettled([transport?.dispose(), discovery !== transport ? discovery?.dispose() : undefined]);
        const failed = results.find(result => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
        this.state.message = '任务已停止，录制步骤已保留。未返回结果的操作需检查手机确认。';
      } catch (error) {
        this.state.message = '录制会话关闭未确认。' + errorMessage(error);
        throw error;
      } finally {
        this.stopping = undefined;
        this.state.busy = false;
        this.changed(this.state);
      }
    });
    this.changed(this.state);
    return stopping;
  }

  private terminated(transport: Transport, error: Error): void {
    if (this.transport !== transport) return;
    ++this.generation;
    this.cancellation?.abort(error); this.cancellation = undefined;
    this.unsubscribe?.(); this.unsubscribe = undefined; this.transport = undefined;
    this.state.connected = false; this.state.busy = false; this.forgetScreen();
    this.state.message = `${errorMessage(error)} 已断开，可检查手机后重新连接；录制步骤仍保留。`;
    this.changed(this.state);
  }

  /** Edits the draft only. The action may have changed the device, so do not regroup across it. */
  undo(): void {
    if (this.state.busy) throw new Error('请等待当前操作完成。');
    if (!this.state.steps.length) return;
    this.state.steps.pop();
    for (const index of this.groupBreaks) if (index > this.state.steps.length) this.groupBreaks.delete(index);
    this.groupBreaks.add(this.state.steps.length);
    this.state.suggestion = undefined;
    this.state.replayFailure = undefined;
    this.state.message = '已移除最后一步，设备画面保持当前状态。';
    this.changed(this.state);
  }

  clear(): void {
    if (this.state.busy) throw new Error('当前任务尚未结束。');
    this.state.steps = [];
    this.groupBreaks.clear();
    this.state.suggestion = undefined;
    this.state.replayFailure = undefined;
    this.state.message = '已新建空流程。';
    this.changed(this.state);
  }
  yaml(): string {
    const { appId, steps, groupRepeated } = this.state;
    return appId ? composeFlow(appId, groupRepeated ? groupRepeatedSteps(steps, this.groupBreaks) : steps) : '';
  }
  private ensureConnected(): void { if (!this.state.connected || !this.transport) throw new Error('请先连接设备。'); }
  private async refreshAfterSuccess(prefix: string, operation: Operation): Promise<void> {
    try {
      const result = await this.transport!.request('snapshot');
      operation.check();
      this.state.snapshot = parseSnapshot(result);
    } catch (error) {
      operation.check(error);
      this.forgetScreen(); this.state.message = `${prefix}，但画面刷新失败。请手动刷新，不要重复该操作。${errorMessage(error)}`;
    }
  }
  private async perform(action: (operation: Operation) => Promise<void>): Promise<void> {
    if (this.state.busy) throw new Error('请等待当前操作完成。');
    const generation = ++this.generation;
    const cancellation = new AbortController(); this.cancellation = cancellation;
    const operation: Operation = { signal: cancellation.signal, current: () => generation === this.generation && !cancellation.signal.aborted,
      check: error => {
        if (operation.current()) return;
        if (error !== undefined && !(error instanceof OperationStopped)) this.lateError(error);
        throw new OperationStopped();
      } };
    this.state.busy = true; this.changed(this.state);
    try { await action(operation); }
    catch (error) { operation.check(error); this.state.message = errorMessage(error); throw error; }
    finally { if (operation.current()) { this.cancellation = undefined; this.state.busy = false; this.changed(this.state); } }
  }
}
export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
