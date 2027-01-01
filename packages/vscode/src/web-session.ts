import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BridgeClient } from './bridge';
import { queryDeviceChoices, requireSelectable, reserveTouch } from './device-reservation';
import { DebugSource, FlowDebug } from './flow-debug';
import { diagnosticHint } from './flow-help';
import type { FlowCheck } from './flow-check';
import { InteractiveRun } from './interactive-run';
import { checkFlowSyntax, createRunDirectory, javaLaunch, ReplayInput, ToolSettings } from './launcher';
import { Connection, Transport } from './protocol';
import { boundedRead, localFile } from './replay-evidence';
import { errorMessage, RecorderSession } from './session';
import { TraceHistory } from './trace-history';
import { activeFrame, panelCommand, selectorChoices, stepDetail, WorkbenchSource, workbenchState } from './workbench';
import { recoverRecording } from './workbench-device';
import { failureDebugPlan } from './failure-debug';
import { WorkbenchProject } from './workbench-project';
import type { LocalClient } from './web-server';

export interface LocalSettings {
  project: WorkbenchProject;
  tools: ToolSettings;
  appId?: string;
  abilityName?: string;
  moduleName?: string;
  device?: string;
  watches: string[];
}
type Message = Record<string, unknown>;

export function describeCheckResult(root: string, result: FlowCheck, checkedSource: (file: string) => string | undefined) {
  const summary = { passed: '检查通过', blocked: '检查未通过', deferred: '部分条件需要运行时确认' }[result.status];
  const hintFor = diagnosticHint(checkedSource);
  const details = result.diagnostics.slice(0, 6).map(d => {
    const hint = hintFor(d);
    const rel = path.relative(root, d.file);
    const file = !rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
      ? path.basename(d.file) : rel.split(path.sep).join('/');
    const line = d.line ? ` 第 ${d.line} 行` + (d.column ? ` 第 ${d.column} 列` : '') : '';
    return file + line + ' · ' + d.message + (hint ? '\n' + hint : '');
  });
  if (result.diagnostics.length > details.length) details.push(`另有 ${result.diagnostics.length - details.length} 项，完整结果可用 CLI 查看。`);
  return [summary, ...details].join('\n');
}

function identifier(value: unknown, field: string, optional = false) {
  if (optional && (value === undefined || value === '')) return undefined;
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(value)) {
    throw new Error('请填写有效的' + field + '。');
  }
  return value;
}

/** Browser-specific policy. Device ownership, action validation, stepping and evidence live in the shared core. */
export class WebSession implements LocalClient {
  private readonly recording = new RecorderSession(() => this.render(), error => this.notice(errorMessage(error)));
  private readonly source = new WorkbenchSource();
  private readonly breaks = new Map<string, { hash: string; lines: number[] }>();
  private readonly root: string;
  private bridge?: Transport;
  private run?: InteractiveRun;
  private completion?: Promise<void>;
  private pending?: { task: Promise<void>; cancel: AbortController; preparing?: string };
  private listing?: Promise<void>;
  private initialized = false;
  private lastSaved?: {name: string; yaml: string};
  private visible = true;
  private closed = false;
  private webCheck?: unknown;
  private exporting = false;
  private revision = 0;
  private readonly archives = new TraceHistory();

  constructor(private readonly settings: LocalSettings, private readonly send: (event: object) => void,
      private readonly openBridge: () => Promise<Transport> = async () =>
        new BridgeClient(await javaLaunch(this.root, settings.tools, ['harmonyos-bridge']), () => {})) {
    this.root = settings.project.root;
  }

  private notice(message: string) { this.send({type:'notice',message}); }

  private get busy() {
    return !!this.pending || !!this.run?.active || this.recording.state.busy || this.exporting;
  }

  private breakpoints(source: DebugSource) {
    const bp = this.breaks.get(source.key);
    return bp?.hash === source.hash ? bp.lines : [];
  }

  private updateSource(force = false, index?: number) {
    return this.source.update(this.run, this.send, source => this.breakpoints(source), index, force);
  }

  private render() {
    if (this.closed) return;
    const state = workbenchState(this.recording, this.run, {
      visible: this.visible, busy: this.busy, project: path.basename(this.root), includeYaml: true,
      webCheck: this.webCheck, exporting: this.exporting,
      preparing: this.run?.active ? undefined : this.pending?.preparing,
    });
    const saved = this.lastSaved;
    this.send({...state, ...this.archives.presentation(), recordName:saved && saved.yaml === state.yaml ? saved.name : undefined});
    void this.updateSource().catch(error => this.notice(errorMessage(error)));
  }

  private async files(selected?: string) {
    this.send({type:'files', ...await this.settings.project.inventory(), selected});
  }

  private async devices() {
    if (this.listing) return this.listing;
    try {
      if (this.busy || this.recording.state.connected) throw new Error('查询设备前请先断开当前会话。');
      this.listing = this.discover();
      await this.listing;
    } catch (error) {
      // Do not leave a stale selectable target, or conflate a failed probe with an empty list.
      if (!this.closed) this.send({ type: 'devices', devices: [], failed: true });
      throw error;
    } finally {
      this.listing = undefined;
    }
  }

  private async discover() {
    const bridge = await this.openBridge();
    try {
      const devices = await queryDeviceChoices(bridge);
      this.send({type:'devices', devices:devices.filter(d => !this.settings.device || this.settings.device === d.label)});
    } finally { await bridge.dispose(); }
  }

  private async available(bridge: Transport, id: unknown, debug: boolean, signal: AbortSignal) {
    if (typeof id !== 'string' || !id || this.settings.device && id !== this.settings.device) {
      throw new Error('请先选择本次使用的设备。');
    }
    if (this.run?.request.connection.deviceId === id && !await this.run.canReuseDevice()) {
      throw new Error('上一轮设备释放未确认，请先核对设备会话。');
    }
    const device = (await queryDeviceChoices(bridge, debug)).find(item => item.label === id);
    if (!device) throw new Error('目标设备未连接，请刷新设备列表。');
    requireSelectable(device);
    signal.throwIfAborted();
    // Recheck under the same owner protocol used by the editor. Discovery alone grants no ownership.
    await reserveTouch(bridge, id, false, async owner => {
      const recovery = await recoverRecording(this.root, this.settings.tools, id, owner);
      if (recovery.retainedPath) this.notice('超长触摸记录已保留在设备 ' + recovery.retainedPath);
      else if (recovery.savedFile) this.notice('上次触摸记录已归档至 ' + path.relative(this.root, recovery.savedFile));
    });
    signal.throwIfAborted();
    return id;
  }

  private async disconnect() {
    await this.recording.disconnect();
    this.bridge = undefined;
    this.webCheck = undefined;
  }

  private async connect(message: Message, signal: AbortSignal) {
    if (this.recording.state.connected) throw new Error('切换设备前请先断开连接。');
    const appId = identifier(message.appId,'应用包名')!;
    const abilityName = identifier(message.abilityName,'启动 Ability',true);
    await this.settings.project.ensureArtifacts();
    await this.bridge?.dispose();
    const bridge = this.bridge = await this.openBridge();
    try {
      const deviceId = await this.available(bridge, message.device, false, signal);
      const artifactsDir = await createRunDirectory(this.root,'capture');
      signal.throwIfAborted();
      await this.recording.connect(bridge, { deviceId, appId, abilityName, moduleName:this.settings.moduleName, artifactsDir });
    } finally {
      if (!this.recording.state.connected) {
        this.bridge = undefined;
        await bridge.dispose();
      }
    }
  }

  private async start(message: Message, signal: AbortSignal) {
    const fromFailure = message.type === 'debugFailure' || message.type === 'debugStep';
    const previous = message.type === 'rerun' || fromFailure ? this.run : undefined;
    if (fromFailure && (message.confirmed !== true || !previous || message.device !== previous.request.connection.deviceId)) {
      throw new Error('请选回原设备并确认从入口重新执行。');
    }
    const failure = fromFailure ? await failureDebugPlan(previous, message.runId, message.stepId, message.type === 'debugStep') : undefined;
    if (message.type === 'rerun' && (!previous || previous.viewId !== message.runId || !await previous.canRepeat())) {
      throw new Error('上轮结果或设备释放未确认，不能重跑。');
    }
    const { project, tools, moduleName } = this.settings;
    const debug = !!failure || message.type === 'debugFile' || !!previous?.debug;
    let input: ReplayInput, connection: Connection;
    let verify: ((signal: AbortSignal) => Promise<void>) | undefined;
    if (message.type === 'replay' || previous?.request.input.yaml !== undefined) {
      const recorded = previous?.request.connection ?? this.recording.replayConnection;
      if (!recorded || !previous && !this.recording.state.steps.length) throw new Error('请先录制至少一个步骤。');
      if (!previous && message.device !== recorded.deviceId) throw new Error('请选回录制时的设备，或保存后用所选设备运行。');
      connection = recorded;
      input = {yaml:previous?.request.input.yaml ?? this.recording.yaml()};
    } else {
      const name = previous?.request.input.flowPath ?
        path.relative(this.root,previous.request.input.flowPath).split(path.sep).join('/') : message.file;
      const plan = await project.inputs(name);
      input = {flowPath:plan.flowPath};
      verify = async signal => {
        await plan.verify(signal);
        await failure?.verify(signal);
      };
      const deviceId = previous?.request.connection.deviceId ?? message.device;
      if (typeof deviceId !== 'string') throw new Error('请选择运行设备。');
      connection = previous?.request.connection ?? {deviceId, appId:'', moduleName, artifactsDir:this.root,
        abilityName:identifier(message.abilityName,'启动 Ability',true)};
    }
    if (this.recording.state.connected && this.recording.replayConnection?.deviceId !== connection.deviceId) {
      throw new Error('切换运行设备前请先断开录制。');
    }
    if (message.stepTrace === true) input.stepTrace = true;
    if (previous) input.previousAttemptId = previous.attempt?.attemptId;
    await project.ensureArtifacts();
    signal.throwIfAborted();
    if (this.bridge) await this.disconnect();
    const discovery = await this.openBridge();
    try { await this.available(discovery, connection.deviceId, debug, signal); }
    finally { await discovery.dispose(); }
    signal.throwIfAborted();
    const driver: FlowDebug | undefined = debug ? new FlowDebug({
      source: source => driver!.setBreakpoints(source.key, this.breakpoints(source)),
      stopped: () => this.render(), failed: message => this.notice(message), dirty: () => false,
    },this.settings.watches) : undefined;
    if (failure) driver!.stopBeforeFailure(failure.route);
    const run = this.run = new InteractiveRun({root:this.root,tools,connection,input},
      () => this.render(), () => {}, () => this.visible && !this.closed, driver);
    run.previewEnabled = debug;
    ++this.revision;
    this.send({type:'clearEvidence',request:this.revision});
    this.completion = run.execute(verify);
  }

  private async debugCommand(message: Message) {
    const run = this.run;
    const action = panelCommand(run,message.runId,message.seq,message.action);
    const debug = run!.debug!;
    if (action === 'pause') debug.requestPause();
    else await debug.resume(action);
    this.render();
  }

  private async inspect(message: Message) {
    const frame = activeFrame(this.run,message.runId,message.seq,message.index);
    if (!frame) throw new Error('暂停位置已变化，请使用当前调用栈。');
    if (message.type === 'debugSource') return this.updateSource(true,Number(message.index));
    const { source } = frame;
    const line = message.line;
    if (typeof line !== 'number' || !source.lines.has(line)) throw new Error('只能在可执行命令行设置断点。');
    const prior = this.breakpoints(source);
    const lines = prior.includes(line) ? prior.filter(n => n !== line) : [...prior,line];
    this.breaks.set(source.key,{hash:source.hash,lines});
    this.run!.debug!.setBreakpoints(source.key,lines);
    await this.updateSource(true);
  }

  private async evidence(message: Message) {
    if (this.archives.active) {
      const request = ++this.revision;
      const data = await this.archives.evidence(message.runId,message.id);
      if (data && request === this.revision && !this.busy) this.send({...data,request});
      return;
    }
    const run = this.run;
    if (!run?.attempt || this.busy || message.runId !== run.viewId) return;
    const id = message.type === 'replayFailure' ? undefined : run.progress.steps.find(s => s.id === message.id)?.id;
    if (message.type !== 'replayFailure' && !id) return;
    const request = ++this.revision;
    const detail = await stepDetail(run.attempt,run,id);
    if (request === this.revision && run === this.run && !this.busy) this.send({...detail.message,request});
  }

  private async perform(message: Message, signal: AbortSignal) {
    const { project, tools } = this.settings;
    const session = this.recording;
    switch (message.type) {
      case 'connect': return this.connect(message,signal);
      case 'disconnect': return this.disconnect();
      case 'watchSelector': return session.watchSelector(message.snapshotId, message.nodeId, message.source, message.clear === true, message.parentNodeId);
      case 'refresh': return session.refresh();
      case 'undo': return session.undo();
      case 'clear': this.lastSaved = undefined; return session.clear();
      case 'action': return session.action(message.action);
      case 'acceptHint': case 'dismissHint': return session.respondToHint(message.snapshotId,message.type === 'acceptHint');
      case 'groupRepeated':
        if (typeof message.enabled === 'boolean') session.setGrouping(message.enabled);
        return;
      case 'save': {
        if (!session.state.steps.length) throw new Error('请先录制至少一个步骤。');
        const yaml = session.yaml();
        const saved = await project.save(message.name,yaml);
        this.lastSaved = {name:saved,yaml};
        this.send({ type:'saved', name:saved });
        await this.files(saved);
        return;
      }
      case 'debugStep': case 'debugFailure': case 'debugFile': case 'runFile': case 'replay': case 'rerun': return this.start(message,signal);
      case 'browserCheck': {
        const {flowPath,verify,checkedSource} = await project.inputs(message.file,true);
        await verify(signal);
        const result = await checkFlowSyntax(this.root,tools,flowPath,signal);
        await verify(signal);
        signal.throwIfAborted();
        this.notice(describeCheckResult(this.root, result, checkedSource));
        return;
      }
      case 'inspectWeb': {
        const snapshot = session.state.snapshot;
        if (!this.bridge || snapshot?.webContext?.status !== 'READY' || message.snapshotId !== snapshot.snapshotId) return;
        this.webCheck = await this.bridge.request('inspectWeb',{ snapshotId:snapshot.snapshotId });
        return;
      }
      default: throw new Error('不支持的工作台操作。');
    }
  }

  async receive(message: Message) {
    if (this.closed) throw new Error('本地工作台已关闭。');
    if (typeof message.type !== 'string') throw new Error('当前请求缺少操作名称。');
    if (this.archives.active && !['closeTrace','openTrace','listTraces','reportStep','visible'].includes(message.type)) {
      throw new Error('请先退出历史回看。');
    }
    switch (message.type) {
      case 'listTraces':
        if (!this.busy) this.send(await this.archives.list(this.root));
        return;
      case 'openTrace':
        if (this.busy || this.recording.state.connected) throw new Error('请结束录制或运行后回看历史。');
        if (await this.archives.open(this.root,message.name,() => !this.busy && !this.recording.state.connected && !this.closed)) {
          this.send({type:'clearEvidence',request:++this.revision});
          this.render();
        }
        return;
      case 'closeTrace':
        this.archives.clear();
        this.send({type:'clearEvidence',request:++this.revision});
        this.render();
        return;
      case 'ready':
        if (this.initialized) return;
        this.initialized = true;
        this.send({ type:'settings', appId:this.settings.appId, abilityName:this.settings.abilityName, device:this.settings.device });
        this.render();
        await this.files().catch(error => this.notice(errorMessage(error)));
        return this.devices();
      case 'listDevices':
        return this.devices();
      case 'listFiles':
        if (this.busy) throw new Error('请等待当前操作完成。');
        return this.files();
      case 'visible':
        this.visible = message.enabled === true;
        await this.run?.syncPreview();
        this.render();
        return;
      case 'stop':
        if (this.run?.active && this.run.viewId !== message.runId) throw new Error('运行已切换，请核对当前会话。');
        return this.stop();
      case 'debugControl': return this.debugCommand(message);
      case 'debugSource': case 'breakpoint': return this.inspect(message);
      case 'reportStep': case 'runStep': case 'replayFailure': return this.evidence(message);
      case 'runPreview':
        if (this.run?.active && message.runId === this.run.viewId && typeof message.enabled === 'boolean') {
          this.run.previewEnabled = message.enabled;
          await this.run.syncPreview();
          this.render();
        }
        return;
      case 'previewSelector': {
        const snapshot = this.recording.state.snapshot;
        if (!this.bridge || this.busy || !snapshot || snapshot.snapshotId !== message.snapshotId) return;
        const choices = await selectorChoices(this.bridge,snapshot,message.nodeId);
        if (choices && !this.busy && this.recording.state.snapshot === snapshot) this.send(choices);
        return;
      }
    }
    if (this.busy) throw new Error('请等待当前操作完成。');
    this.archives.clear();
    const cancel = new AbortController();
    const task = Promise.resolve().then(() => {
      cancel.signal.throwIfAborted();
      return this.perform(message,cancel.signal);
    });
    const preparing = message.type === 'connect' ? '连接中' : message.type === 'browserCheck' ? '检查中' :
      ['replay','runFile','rerun','debugFile','debugFailure','debugStep'].includes(message.type) ? '准备运行' : undefined;
    this.pending = { task, cancel, preparing };
    this.render();
    try { await task; }
    catch (error) {
      if (!(cancel.signal.aborted && (error === cancel.signal.reason || error instanceof Error && error.name === 'AbortError'))) throw error;
    } finally { this.pending = undefined; this.render(); }
  }

  async report(id: unknown) {
    const run = this.run, attempt = run?.attempt;
    if (this.archives.active || this.closed || this.busy || !run || !attempt || run.viewId !== id) throw new Error('没有可导出的本轮报告。');
    this.exporting = true;
    this.render();
    try {
      if (!await localFile(attempt.attemptDir,'agent-manifest.json')) throw new Error('本轮没有完整的证据清单。');
      const script = path.resolve(__dirname,'../evidence-report/scripts/export-run-evidence.mjs');
      const { exportRunEvidence } = await import(pathToFileURL(script).href);
      const file = path.join(attempt.artifactsDir,'maestro-evidence-' + randomUUID() + '.html');
      await exportRunEvidence(attempt.attemptDir,file);
      return await boundedRead(file,64 * 1024 * 1024);
    } finally { this.exporting = false; this.render(); }
  }

  private async stop() {
    if (this.run?.active) return this.run.stop();
    this.pending?.cancel.abort();
    if (this.recording.state.busy) await this.recording.stop(this.bridge);
    else if (this.recording.state.connected && !this.pending) await this.disconnect();
  }

  async close() {
    this.closed = true;
    this.pending?.cancel.abort();
    try {
      // Never interrupt an in-flight tap and treat it as unexecuted. Let the bounded bridge finish first.
      await this.pending?.task.catch(() => {});
      await this.listing?.catch(() => {});
      if (this.run?.active) await this.run.stop();
      await this.completion;
      if (this.recording.state.connected) await this.disconnect();
      if (this.run && !await this.run.canReuseDevice()) throw new Error('运行已结束，未确认设备释放，请核对本轮产物。');
    } finally { await this.bridge?.dispose(); }
  }
}
