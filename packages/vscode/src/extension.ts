import * as vscode from 'vscode';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as fs from 'node:fs/promises';
import { BridgeClient } from './bridge';
import { readHapSetting } from './hap-preparation';
import { queryDeviceChoices, requireSelectable, reserveTouch } from './device-reservation';
import { checkFlowSyntax, createRunDirectory, javaLaunch, ReplayInput, replayInputs, suiteInputs, ToolSettings } from './launcher';
import { Connection, object, string } from './protocol';
import { RecorderSession, OperationStopped, errorMessage } from './session';
import { boundedRead, localFile, replayFileHash, ReplayEvidenceLink, verifiedYamlLine } from './replay-evidence';
import { openReplayLink } from './evidence-editor';
import { saveBaseline } from './visual-baseline';
import { pickCalibration } from './calibration-view';
import { InteractiveRun, RunRequest } from './interactive-run';
import { registerFlowDebugger } from './flow-debug-adapter';
import type { FlowDebug } from './flow-debug';
import { sourceSnapshot, StepSource } from './live-trace';
import { coordinateTaps, importTouchRecording, TouchLayouts } from './touch-import';
import { TouchRecording } from './touch-recording';
import { failureDebugPlan } from './failure-debug';
import { hdc, archiveTouch, recoverRecording } from './workbench-device';
import { TraceHistory } from './trace-history';
import { activeFrame, panelCommand, selectorChoices, stepDetail, WorkbenchSource, workbenchState } from './workbench';
import { editor } from './recorder-panel';
import { FlowCheck, syntax } from './flow-check';
import { FlowProblems } from './flow-problems';
import { hasFlowHeader, registerMaestroCompletion, registerMaestroDefinitions, registerMaestroFixes } from './yaml-completion';
import { FlowTesting, PlannedRun } from './flow-testing';
import { reviewRun, failureSelection } from './run-review';
import { ImpactView } from './impact-view';
import { collectFlowFiles } from './flow-dependencies';
import { documentFileKey, matchesDocumentPath, pathKey } from './file-path';

let recorder: Recorder | undefined;
export function activate(context: vscode.ExtensionContext): { getStatus(): { panelOpen: boolean; connected: boolean; busy: boolean; steps: number }; getFlowCounts(): { suites: number; entries: number } } {
  recorder = new Recorder(context);
  recorder.registerDebugger();
  context.subscriptions.push(recorder.impact, recorder.tests,
    vscode.commands.registerCommand('harmonyosRecorder.history', () => recorder!.handle(() => recorder!.tests.history())),
    vscode.commands.registerCommand('harmonyosRecorder.impact', (uri?: vscode.Uri | vscode.Uri[], selected?: vscode.Uri[]) =>
      recorder!.handle(() => recorder!.impact.show(Array.isArray(uri) ? uri : selected?.length ? selected : uri ? [uri] : undefined))),
    vscode.commands.registerCommand('harmonyosRecorder.loadSuites', (uri?: vscode.Uri | vscode.Uri[], selected?: vscode.Uri[]) =>
      recorder!.handle(() => recorder!.impact.show(Array.isArray(uri) ? uri : selected?.length ? selected : uri ? [uri] : undefined, true))),
    vscode.commands.registerCommand('harmonyosRecorder.impactFromGit', (uri?: vscode.Uri | vscode.Uri[], selected?: vscode.Uri[], since?: string) =>
      recorder!.handle(() => recorder!.impact.fromGit(Array.isArray(uri) ? uri : selected?.length ? selected : uri ? [uri] : undefined, since))),
    vscode.commands.registerCommand('harmonyosRecorder.runRecommended', () => recorder!.handle(() => recorder!.tests.runRecommended())),
    vscode.commands.registerCommand('harmonyosRecorder.refreshImpact', () => recorder!.handle(() => recorder!.impact.reload())),
    vscode.commands.registerCommand('harmonyosRecorder.exportImpact', () => recorder!.handle(() => recorder!.impact.exportReport())),
    vscode.commands.registerCommand('harmonyosRecorder.checkImpact', () => recorder!.handle(() => recorder!.impact.checkAffected())),
    vscode.commands.registerCommand('harmonyosRecorder.openReference', (file: string, line: number) =>
      recorder!.handle(() => recorder!.impact.openFile(file, line))));
  context.subscriptions.push(recorder, registerMaestroCompletion(), registerMaestroFixes(), registerMaestroDefinitions());
  context.subscriptions.push(vscode.commands.registerCommand('harmonyosRecorder.importTouch', () => recorder!.handle(() => recorder!.pickTouchRecording())));
  context.subscriptions.push(vscode.commands.registerCommand('harmonyosRecorder.checkSyntax', (uri?: vscode.Uri) =>
    recorder!.handle(() => recorder!.checkSyntax(uri?.scheme === 'file' ? uri.fsPath : undefined))));
  context.subscriptions.push(vscode.commands.registerCommand('harmonyosRecorder.checkSelected',
    (uri?: vscode.Uri | vscode.Uri[], selection?: vscode.Uri[]) => recorder!.handle(() =>
      recorder!.checkSelected(Array.isArray(uri) ? uri : selection?.length ? selection : uri ? [uri] : undefined))));
  context.subscriptions.push(vscode.commands.registerCommand('harmonyosRecorder.checkReadiness', () => recorder!.handle(() => recorder!.checkReadiness())));
  context.subscriptions.push(vscode.commands.registerCommand('harmonyosRecorder.calibrate', () => recorder!.handle(() => recorder!.calibrate())));
  context.subscriptions.push(vscode.commands.registerCommand('harmonyosRecorder.saveBaseline', () => recorder!.handle(() => recorder!.pickBaseline())));
  for (const [name, action] of Object.entries({ open: () => recorder!.open(), connect: () => recorder!.connect(), save: () => recorder!.save(), replay: () => recorder!.replay(), runFile: () => recorder!.pickFlow(), runFileWithHap: () => recorder!.pickFlow(true), rerun: () => recorder!.rerun(), stop: () => recorder!.stop() })) {
    context.subscriptions.push(vscode.commands.registerCommand(`harmonyosRecorder.${name}`, () => recorder!.handle(action)));
  }
  return { getStatus: () => recorder!.status(), getFlowCounts: () => recorder!.tests.counts() };
}
export async function deactivate(): Promise<void> { await recorder?.shutdown(); recorder = undefined; }

async function openFileDocuments(file: string, dirtyOnly = false): Promise<vscode.TextDocument[]> {
  const key = await documentFileKey(file);
  const documents = vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === 'file' && (!dirtyOnly || doc.isDirty));
  const keys = await Promise.all(documents.map(doc => documentFileKey(doc.uri.fsPath)));
  return documents.filter((_, index) => keys[index] === key);
}

export async function saveRecordedFlow(destination: vscode.Uri, yaml: string): Promise<void> {
  const documents = destination.scheme === 'file' ? await openFileDocuments(destination.fsPath) :
    vscode.workspace.textDocuments.filter(doc => doc.uri.toString() === destination.toString());
  if (documents.some(doc => doc.isDirty)) throw new Error(`目标文件有未保存的编辑，请先保存修改或为录制的 Flow 另选文件名：${destination.fsPath}`);
  const existing = documents[0];
  if (existing) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(existing.uri, new vscode.Range(new vscode.Position(0, 0), existing.lineAt(existing.lineCount - 1).range.end), yaml);
    if (!await vscode.workspace.applyEdit(edit) || !await existing.save()) throw new Error(`无法保存录制的 Flow：${destination.fsPath}`);
  } else {
    await vscode.workspace.fs.writeFile(destination, Buffer.from(yaml, 'utf8'));
  }
  await vscode.window.showTextDocument(existing ?? await vscode.workspace.openTextDocument(destination), { viewColumn: vscode.ViewColumn.Beside });
}

export async function assertSavedFlowInputs(flowPath: string | string[], context?: Pick<RunRequest, 'root' | 'tools'>, signal?: AbortSignal,
  changed?: ReadonlySet<vscode.TextDocument>): Promise<void> {
  const directory = typeof flowPath === 'string' && (await fs.stat(flowPath)).isDirectory() ? flowPath : undefined;
  const isDirty = (document: vscode.TextDocument) => document.uri.scheme === 'file' && document.isDirty;
  if (!changed?.size && !vscode.workspace.textDocuments.some(isDirty)) return;
  let seeds = Array.isArray(flowPath) ? flowPath : [flowPath];
  let config: string | null = null;
  if (directory) {
    if (!context) throw new Error('请先保存修改，或配置 CLI 以核对套件范围。');
    const plan = await suiteInputs(context.root, context.tools, directory, signal);
    seeds = plan.flows;
    config = plan.config;
  }
  const { files, issue } = await collectFlowFiles(seeds, async file => {
    signal?.throwIfAborted();
    try { return await fs.readFile(file, 'utf8'); } catch { return undefined; }
  });
  if (config) files.unshift(config);
  const dirty = [...vscode.workspace.textDocuments.filter(isDirty), ...(changed ?? [])];
  const dirtyFiles = new Set(await Promise.all(dirty.map(document => documentFileKey(document.uri.fsPath))));
  if (!dirtyFiles.size) return;
  for (const file of files) {
    if (dirtyFiles.has(await documentFileKey(file))) throw new Error(
      (changed ? '检查期间文件发生改动，请保存后重新检查：' : '请先保存此次操作涉及的文件：') + file);
  }
  if (issue && dirty.some(doc => /\.(?:ya?ml|js)$/i.test(doc.uri.fsPath) || ['yaml', 'javascript'].includes(doc.languageId))) {
    const reason = { limit: '依赖扫描已达到文件数量上限', dynamic: '引用包含动态路径',
      read: '无法读取引用文件', parse: '无法完整解析 YAML' }[issue.reason];
    throw new Error(reason + '，请先保存未保存的 YAML 和 JavaScript 文件，再运行。涉及文件 ' + issue.file);
  }
}

class Recorder implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private bridge: BridgeClient | undefined;
  private run?: InteractiveRun;
  private activeDebug?: FlowDebug;
  private failureLaunch?: { id: string; step: string; completed: boolean };
  private debugSession?: vscode.DebugSession;
  private readonly panelSource = new WorkbenchSource();
  private readonly plans = new WeakMap<InteractiveRun, PlannedRun>();
  private runTask?: Promise<void>;
  private evidenceLinks: ReplayEvidenceLink[] = [];
  private evidenceRequest = 0;
  private readonly archives = new TraceHistory();
  private exportingEvidence = false;
  private touch?: TouchRecording;
  private touchTask?: Promise<void>;
  private touchStopped = false;
  private touchStatus = '在测试设备上打开目标应用，然后开始录制。';
  private touchFlow?: RunRequest;
  private preparingRun = false;
  private checkingWeb = false;
  private webCheck: unknown;
  private preparationCancelled = false;
  private preparingInputs?: AbortController;
  readonly impact = new ImpactView(uri => this.settings(uri), uris => this.checkSelected(uris));
  readonly tests = new FlowTesting(this.impact, request => this.startPlanned(request), openReplayLink);
  private disposed = false;
  private readonly activeLine = vscode.window.createTextEditorDecorationType({
    isWholeLine: true, backgroundColor: new vscode.ThemeColor('editor.stackFrameHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.infoForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  private highlightRequest = '';
  private decorationRevision = 0;
  private liveSource?: { attempt: string; snapshot: string; bytes: Promise<Buffer | undefined> };
  private readonly syntaxDiagnostics = new FlowProblems();
  private syntaxRevision = 0;
  private readonly syntaxChecks = new Map<string, { job: AbortController; changed: Set<vscode.TextDocument> }>();
  private readonly editorListeners = [
    vscode.debug.onDidChangeBreakpoints(() => this.refreshSource(true)),
    vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
    vscode.workspace.onDidChangeTextDocument(() => this.decorate()),
    vscode.workspace.onDidChangeTextDocument(event => {
      if (!event.contentChanges.length || event.document.uri.scheme !== 'file') return;
      this.syntaxRevision++;
      this.clearSyntax(event.document.uri, true);
      for (const { changed } of this.syntaxChecks.values()) changed.add(event.document);
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      if (document.uri.scheme === 'file') this.clearSyntax(document.uri);
    }),
    vscode.workspace.onDidSaveTextDocument(document => {
      const root = vscode.workspace.getWorkspaceFolder(document.uri);
      if (!vscode.workspace.isTrusted || !root || document.uri.scheme !== 'file' ||
          !/\.ya?ml$/i.test(document.uri.fsPath) ||
          !vscode.workspace.getConfiguration('harmonyosRecorder', document.uri).get('checkSyntaxOnSave', false) ||
          !hasFlowHeader(document.getText())) return;
      void this.validateSyntax(document.uri, root.uri.fsPath, document).catch(error => this.output.appendLine(errorMessage(error)));
    }),
  ];
  private readonly output = vscode.window.createOutputChannel('HarmonyOS Recorder');
  private readonly session = new RecorderSession(() => this.render(),
    error => this.output.appendLine('已结束的录制操作返回错误。' + errorMessage(error)));
  private displayedRecording?: { appId: string; count: number; steps: readonly string[]; groupRepeated: boolean };
  private touchHints = false;
  private get touchOptions() { return { groupRepeated: this.session.state.groupRepeated, assertionHints: this.touchHints }; }
  private root: string | undefined;
  private connecting = false;
  private connectionAttempt = 0;
  constructor(private readonly context: vscode.ExtensionContext) {}

  status() { return { panelOpen: !!this.panel, connected: this.session.state.connected, busy: this.busy, steps: this.session.state.steps.length }; }
  private get busy(): boolean { return this.session.state.busy || this.connecting || this.preparingRun || this.checkingWeb || !!this.run?.active || !!this.touch; }
  private trusted(): void { if (!vscode.workspace.isTrusted) throw new Error('请先信任当前工作区，再运行本地设备工具。'); }
  async handle<T>(action: () => T | Promise<T>): Promise<T | undefined> {
    try { this.trusted(); return await action(); }
    catch (error) {
      if (error instanceof OperationStopped) return;
      void this.panel?.webview.postMessage({ type:'notice', message: errorMessage(error) });
      this.output.appendLine(errorMessage(error));
      void vscode.window.showErrorMessage(errorMessage(error));
      this.render();
    }
  }
  open(beside = false): void {
    this.trusted();
    if (this.panel) { this.panel.reveal(undefined, beside); return; }
    this.panel = editor.create(this.context, beside, message => {
      void this.handle(() => this.message(message));
    });
    this.panel.onDidChangeViewState(() => { void this.run?.syncPreview().catch(error => this.output.appendLine(errorMessage(error))); this.render(); });
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      this.displayedRecording = undefined;
      void this.run?.syncPreview().catch(error => this.output.appendLine(errorMessage(error)));
      if (!this.run?.active) void this.stop().catch(error => this.output.appendLine(errorMessage(error)));
    });
  }
  private settings(uri?: vscode.Uri): ToolSettings {
    const config = vscode.workspace.getConfiguration('harmonyosRecorder', uri);
    return { cliDirectory: config.get<string>('cliDirectory', ''), javaPath: config.get<string>('javaPath', ''),
      deviceStateDirectory: config.get<string>('deviceStateDirectory', '').trim(),
      hdcPath: config.get<string>('hdcPath', ''), hostRecordingFfmpeg: config.get<string>('hostRecordingFfmpeg', ''),
      hostRecordingDeduplicateFrames: config.get<boolean | null>('hostRecordingDeduplicateFrames') ?? undefined };
  }
  private async chooseDevice(bridge: BridgeClient, placeHolder: string, requested?: string, inspect = false, debug = false): Promise<string | undefined> {
    const devices = await queryDeviceChoices(bridge, debug);
    if (!devices.length) throw new Error('未找到设备，请检查 HDC、USB 调试和设备授权。');
    const own = this.session.state.connected ? this.session.replayConnection?.deviceId : undefined;
    if (own) {
      const active = devices.find(d => d.label === own && d.status === 'busy');
      if (active) active.description = '当前面板已连接 · 开始录制前会先断开';
    }
    const chosen = requested ? devices.find(d => d.label === requested) : await editor.pickDevice(devices, placeHolder);
    if (!chosen) {
      if (requested) throw new Error('原设备未连接，已取消复测。');
      return;
    }
    return inspect ? chosen.label : requireSelectable(chosen, own);
  }
  async startTouch(): Promise<void> {
    if (this.busy) return;
    await this.prepare(async root => {
      const tools = this.settings();
      const discovery = new BridgeClient(await javaLaunch(root, tools, ['harmonyos-bridge']), text => this.output.append(text));
      let deviceId: string | undefined;
      try {
        deviceId = await this.chooseDevice(discovery, '选择录制用的鸿蒙测试设备');
      } finally { await discovery.dispose(); }
      if (!deviceId || this.preparationCancelled || this.disposed) return;
      if (this.run?.request.connection.deviceId === deviceId && !await this.run.canReuseDevice()) {
        throw new Error('上一轮回放未确认释放设备，请先检查设备会话。');
      }
      const config = vscode.workspace.getConfiguration('harmonyosRecorder');
      const appId = await vscode.window.showInputBox({
        title: '确认当前在前台的测试应用包名',
        value: this.session.state.appId || config.get<string>('appId', ''),
        validateInput: value => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value) ? null : '请输入有效的应用包名。',
      });
      if (!appId || this.preparationCancelled || this.disposed) return;
      await this.session.disconnect();
      const bridge = this.bridge;
      this.bridge = undefined;
      await bridge?.dispose();
      if (this.preparationCancelled || this.disposed) return;
      const artifactsDir = await createRunDirectory(root, 'touch');
      if (this.preparationCancelled || this.disposed) return;
      const connection = { deviceId, appId, artifactsDir,
        abilityName: config.get<string>('abilityName', '').trim() || undefined, moduleName: config.get<string>('moduleName', '').trim() || undefined };
      this.touchStopped = false;
      this.touchFlow = undefined;
      this.touchStatus = '正在启动录制，请等面板提示。';
      const guard = new BridgeClient(await javaLaunch(root, tools, ['harmonyos-bridge']), text => this.output.append(text));
      let reservation, recorder: TouchRecording;
      try {
        reservation = await reserveTouch(guard, deviceId, true,
          owner => this.recoverTouch(root, tools, connection.deviceId, owner),
          () => { void this.stopTouch().catch(error => this.output.appendLine(errorMessage(error))); });
        if (!reservation) throw new Error('未取得设备占用。');
        if (this.preparationCancelled || this.disposed) {
          try { await reservation.release(); } finally { await guard.dispose(); }
          return;
        }
        recorder = new TouchRecording(hdc(tools), deviceId, appId,
          () => { if (!this.touchStopped) { this.touchStatus = '正在录制，请在测试应用内点击或滑动。'; this.render(); } },
          count => { if (!this.touchStopped) { this.touchStatus = `正在录制 · 已识别 ${count} 次点击或滑动`; this.render(); } },
          error => this.output.appendLine(errorMessage(error)),
          (events, layouts) => archiveTouch(artifactsDir, events, layouts), reservation.token);
      } catch (error) {
        reservation?.abandon();
        await guard.dispose();
        throw error;
      }
      const owner = reservation;
      this.touch = recorder;
      this.touchTask = (async () => {
        try {
          const result = await recorder.result;
          if (result.busy) throw new Error('设备已有录制或遗留录制文件，请检查归属后重试。');
          if (!result.released) throw new Error(result.detail ? `设备释放未确认。 ${result.detail}` : '录制进程或文件未确认清理，请检查设备后再试。');
          await owner.release();
          if (result.retainedPath) {
            this.touchStatus = this.reportRetainedTouch(result.retainedPath);
            return;
          }
          if (!result.started) throw new Error(result.detail ?? '录制未启动，请检查测试应用是否在前台。');
          let flow: ReturnType<typeof importTouchRecording>;
          try { flow = importTouchRecording(appId, result.events, result.layouts,
            process.env.MAESTRO_HARMONYOS_ACCESSIBILITY?.trim() === 'true', this.touchOptions); }
          catch (error) {
            if (result.events.trim()) {
              throw new Error(`${errorMessage(error)} 原始记录已保存到本次产物目录，录制已释放。`);
            }
            throw new Error(`${errorMessage(error)} 录制已释放。`);
          }
          const flowPath = path.join(artifactsDir, 'touch-flow.yaml');
          await fs.writeFile(flowPath, flow.yaml, { encoding: 'utf8', flag: 'wx' });
          this.touchFlow = { root, tools, connection, input: { flowPath } };
          const points = coordinateTaps(flow.yaml);
          this.touchStatus = `已生成 ${flow.steps} 步，跳过 ${flow.skipped} 条 · 录制已释放` +
            (flow.hints ? ` · ${flow.hints} 条断言建议已写为注释` : '') +
            (points ? ` · ${points} 处使用坐标，回放前请核对` : '');
          if (!this.disposed && this.panel) await vscode.window.showTextDocument(vscode.Uri.file(flowPath), { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true });
        } catch (error) {
          this.touchStatus = errorMessage(error);
        } finally {
          owner.abandon();
          await guard.dispose();
          this.touch = undefined;
          this.render();
        }
      })();
    });
  }
  async stopTouch(): Promise<void> {
    const recorder = this.touch;
    if (!recorder || this.touchStopped) return;
    this.touchStopped = true;
    this.touchStatus = '正在停止并读取录制结果。';
    this.render();
    try { await recorder.stop(); }
    catch (error) {
      if (this.touch !== recorder) return;
      this.touchStopped = false;
      this.touchStatus = '停止请求未确认，设备端录制到期后会自动停止。';
      this.render();
      throw error;
    }
  }
  async replayTouch(): Promise<void> {
    const request = this.touchFlow;
    if (!request) return;
    const file = request.input.flowPath;
    if (file && (await openFileDocuments(file, true)).length) {
      throw new Error('请先保存对录制 YAML 的修改。');
    }
    if (file) {
      const content = await fs.readFile(file, 'utf8');
      const points = coordinateTaps(content);
      if (points) {
        const proceed = '已核对，继续回放';
        const answer = await vscode.window.showWarningMessage(
          `录制中有 ${points} 处按坐标点击。请核对设备方向、页面布局和点击后的断言。`, { modal: true }, proceed);
        if (answer !== proceed || request !== this.touchFlow) return;
        if ((await openFileDocuments(file, true)).length || content !== await fs.readFile(file, 'utf8')) {
          throw new Error('录制文件已更改，请保存并重新核对后回放。');
        }
      }
    }
    await this.prepare(async () => request);
  }
  private reportRetainedTouch(file: string): string {
    const message = `录制超过 4 MiB，设备已释放。原始记录保留在设备 ${file}`;
    this.output.appendLine(message);
    void vscode.window.showInformationMessage(message);
    return message;
  }
  private async verifyBeforeUse(root: string, tools: ToolSettings, deviceId: string, connected?: BridgeClient): Promise<void> {
    const bridge = connected ?? new BridgeClient(await javaLaunch(root, tools, ['harmonyos-bridge']), text => this.output.append(text));
    try {
      await reserveTouch(bridge, deviceId, false, owner => this.recoverTouch(root, tools, deviceId, owner));
    } finally { if (!connected) await bridge.dispose(); }
  }
  private async recoverTouch(root: string, tools: ToolSettings, deviceId: string, owner?: string): Promise<void> {
    const result = await recoverRecording(root, tools, deviceId, owner);
    const { savedFile } = result;
    if (savedFile) this.output.appendLine(`恢复的 UITest 记录：${savedFile}`);
    if (!result.recovered) return;
    this.touchStatus = result.retainedPath ? this.reportRetainedTouch(result.retainedPath)
      : savedFile ? '遗留录制已释放。原始记录已保存，可从命令面板导入。' : '空的遗留录制已清理，设备已释放。';
    this.render();
    if (savedFile) {
      const uri = vscode.Uri.file(savedFile);
      void this.handle(async () => {
        const action = await vscode.window.showInformationMessage(this.touchStatus, '打开记录');
        if (action === '打开记录') await vscode.commands.executeCommand('vscode.open', uri);
      });
    }
  }
  async pickTouchRecording(): Promise<void> {
    const files = await vscode.window.showOpenDialog({
      openLabel: '导入 UITest 触摸记录',
      canSelectMany: false,
      filters: { 'UITest JSON Lines': ['jsonl', 'txt', 'log'] },
    });
    if (!files?.[0] || files[0].scheme !== 'file') return;
    const config = vscode.workspace.getConfiguration('harmonyosRecorder');
    const appId = await vscode.window.showInputBox({
      title: '确认录制时操作的测试应用包名',
      value: this.session.state.appId || config.get<string>('appId', ''),
      validateInput: value => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value) ? null : '请输入有效的应用包名。',
    });
    if (!appId) return;
    const data = await boundedRead(files[0].fsPath, 4 * 1024 * 1024);
    let layouts: TouchLayouts | undefined;
    const sidecar = await localFile(path.dirname(files[0].fsPath), 'uitest-layouts.json');
    if (sidecar) {
      try {
        const evidence: unknown = JSON.parse((await boundedRead(sidecar, 9 * 1024 * 1024)).toString('utf8'));
        if (object(evidence) && evidence.schemaVersion === 1 && evidence.recordSha256 === replayFileHash(data) &&
            object(evidence.layouts) && object(evidence.layouts.after)) {
          layouts = { initial: evidence.layouts.initial, after: evidence.layouts.after };
        }
      } catch { /* Events without matching layout evidence are imported as coordinates. */ }
    }
    const result = importTouchRecording(appId, new TextDecoder('utf-8', { fatal: true }).decode(data), layouts,
      process.env.MAESTRO_HARMONYOS_ACCESSIBILITY?.trim() === 'true', this.touchOptions);
    const document = await vscode.workspace.openTextDocument({ language: 'yaml', content: result.yaml });
    await vscode.window.showTextDocument(document);
    void vscode.window.showInformationMessage(`已导入 ${result.steps} 步，跳过 ${result.skipped} 条记录。` +
      (result.hints ? `${result.hints} 条断言建议已写为注释。` : '') + '请检查选择器与坐标，再保存并回放。');
  }
  async checkSyntax(preferred?: string): Promise<void> {
    const editor = vscode.window.activeTextEditor?.document;
    const active = editor?.uri.scheme === 'file' && /\.ya?ml$/i.test(editor.uri.fsPath) ? editor.uri.fsPath : undefined;
    const file = preferred ?? active ?? (await vscode.window.showOpenDialog({
      canSelectMany: false, openLabel: '检查 Flow', filters: { YAML: ['yaml', 'yml'] },
    }))?.find(uri => uri.scheme === 'file')?.fsPath;
    if (!file) return;
    if ((await openFileDocuments(file, true)).length) {
      throw new Error('请先保存当前 YAML，再运行语法检查。');
    }
    const uri = vscode.Uri.file(file);
    const document = (await fs.stat(file)).isDirectory() ? undefined : await vscode.workspace.openTextDocument(uri);
    const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath ?? await this.workspaceRoot();
    const result = await this.validateSyntax(uri, root, document);
    if (!result) {
      if (document?.isDirty) void vscode.window.showInformationMessage('YAML 在检查期间有改动，请保存后重新检查。');
      return;
    }
    const name = path.basename(file);
    const scope = result.syntaxOnly ? '语法检查（旧版 CLI 仅检查语法）' : '离线检查';
    if (result.status === 'blocked') {
      this.output.show(true);
      void vscode.window.showErrorMessage(`${name} 的${scope}未通过，请查看“问题”面板或 HarmonyOS Recorder 输出。`);
    } else if (result.status === 'deferred' || result.diagnostics.length) {
      void vscode.window.showWarningMessage(`${name} 没有阻塞项。${result.diagnostics.length} 条警告，部分检查需在运行时确认。`);
    } else {
      void vscode.window.showInformationMessage(`${name} 通过 Maestro ${scope}。`);
    }
  }
  async checkSelected(selection?: readonly vscode.Uri[]): Promise<void> {
    const files = selection ?? await vscode.window.showOpenDialog({
      title: '批量检查 Flow 语法', canSelectMany: true, canSelectFolders: false,
      filters: { 'Maestro Flow': ['yaml', 'yml'] },
    });
    if (!files?.length || this.disposed) return;
    const folder = vscode.workspace.getWorkspaceFolder(files[0]);
    if (!folder || files.some(file => file.scheme !== 'file' || vscode.workspace.getWorkspaceFolder(file)?.uri.fsPath !== folder.uri.fsPath)) {
      throw new Error('请在同一个本地工作区目录内选择 YAML 文件。');
    }
    const root = folder.uri.fsPath, tools = this.settings(files[0]);
    const keys = new Set(files.map(file => pathKey(file.fsPath)));
    const job = new AbortController(), changed = new Set<vscode.TextDocument>();
    for (const key of keys) {
      this.syntaxChecks.get(key)?.job.abort();
      this.syntaxChecks.set(key, { job, changed });
    }
    try {
      await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: '正在批量检查 Flow 语法', cancellable: true,
      }, async (_, token) => {
        const stop = token.onCancellationRequested(() => job.abort());
        try {
          if (token.isCancellationRequested) return;
          const inputs = await syntax.syntaxInputs(root, files.map(file => file.fsPath));
          for (const file of inputs) {
            job.signal.throwIfAborted();
            if (!(await fs.stat(file)).isFile()) throw new Error('请选择 YAML 文件。检查整个目录请使用“检查 Flow 语法”。');
          }
          await assertSavedFlowInputs(inputs, { root, tools }, job.signal);
          const result = await syntax.runSyntaxBatch(await javaLaunch(root, tools, []), inputs, job.signal);
          const revision = this.syntaxRevision;
          if (changed.size) await assertSavedFlowInputs(inputs, { root, tools }, job.signal, changed);
          if (job.signal.aborted || this.disposed) return;
          const sources = result.entries.map(({ file, diagnostics, error }) => ({
            uri: vscode.Uri.file(file), issues: error ? [{ file, code: 'INPUT_ERROR', severity: 'error' as const, message: error }] : diagnostics,
          }));
          if (!await this.syntaxDiagnostics.publishMany(sources, job.signal, () => revision === this.syntaxRevision)) {
            void vscode.window.showInformationMessage('检查期间文件发生改动，请保存后重新检查。');
            return;
          }
          const { files: count, filesWithErrors, errors, filesNotRead } = result.summary;
          const report = `共 ${count} 个入口，${filesWithErrors} 个受影响，${filesNotRead} 个无法读取，${errors} 处语法错误。`;
          this.output.appendLine(`批量语法检查 · ${report}`);
          if (result.code === 0) {
            void vscode.window.showInformationMessage(`${count} 个入口通过语法检查。素材和脚本依赖请用单文件或套件离线检查。`);
          } else {
            const logged = new Set();
            for (const { uri, issues } of sources) {
              if (issues.length) this.output.appendLine(`入口 ${uri.fsPath}`);
              for (const issue of issues) {
                if (logged.has(issue)) continue;
                logged.add(issue);
                this.output.appendLine(`${issue.file}:${issue.line ?? 1}:${issue.column ?? 1} [${issue.code}] ${issue.message}`);
              }
            }
            void vscode.window.showErrorMessage(report + '请查看“问题”面板。');
          }
        } finally { stop.dispose(); }
      });
    } catch (error) {
      if (!job.signal.aborted) throw error;
    } finally {
      for (const key of keys) if (this.syntaxChecks.get(key)?.job === job) this.syntaxChecks.delete(key);
    }
  }
  private clearSyntax(uri: vscode.Uri, edited = false): void {
    const key = pathKey(uri.fsPath);
    this.syntaxChecks.get(key)?.job.abort();
    this.syntaxChecks.delete(key);
    this.syntaxDiagnostics.clear(uri, edited);
  }
  private async validateSyntax(uri: vscode.Uri, root: string, document?: vscode.TextDocument): Promise<FlowCheck | undefined> {
    if (this.disposed || document?.isDirty || document?.isClosed) return;
    const key = pathKey(uri.fsPath);
    this.clearSyntax(uri);
    const job = new AbortController(), changed = new Set<vscode.TextDocument>();
    this.syntaxChecks.set(key, { job, changed });
    try {
      const tools = this.settings(uri);
      await assertSavedFlowInputs(uri.fsPath, { root, tools }, job.signal);
      const result = await checkFlowSyntax(root, tools, uri.fsPath, job.signal);
      const revision = this.syntaxRevision;
      if (changed.size) await assertSavedFlowInputs(uri.fsPath, { root, tools }, job.signal, changed);
      if (job.signal.aborted || this.disposed || document?.isDirty || document?.isClosed) return;
      if (!await this.syntaxDiagnostics.publish(uri, result.diagnostics, job.signal,
        () => this.syntaxRevision === revision)) return;
      this.output.appendLine(`${result.syntaxOnly ? '仅检查语法' : '离线检查'} ${uri.fsPath} [${result.status}]`);
      for (const issue of result.diagnostics) {
        this.output.appendLine(`${issue.file}:${issue.line ?? 1}:${issue.column ?? 1} [${issue.severity} · ${issue.code}] ${issue.message}`);
      }
      for (const asset of result.assets) this.output.appendLine(`[${asset.kind}] ${asset.path}`);
      return result;
    } catch (error) {
      if (!job.signal.aborted) throw error;
    } finally {
      if (this.syntaxChecks.get(key)?.job === job) this.syntaxChecks.delete(key);
    }
  }
  private async workspaceRoot(): Promise<string> {
    if (this.root) return this.root;
    const folders = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file');
    if (!folders?.length) throw new Error('请先打开本地项目目录。');
    const chosen = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: '选择保存流程产物的项目' });
    if (!chosen || chosen.uri.scheme !== 'file') throw new Error('未选择本地项目。');
    this.root = chosen.uri.fsPath;
    return this.root;
  }
  async checkReadiness(): Promise<void> {
    if (this.busy || this.session.state.connected) throw new Error('请结束当前设备操作后再检查运行环境。');
    const root = await this.workspaceRoot();
    const settings = this.settings();
    const launch = await javaLaunch(root, settings, ['harmonyos-bridge']);
    const bridge = new BridgeClient(launch, text => this.output.append(text), 20_000);
    try {
      await bridge.request('agent.describe');
      const selected = await this.chooseDevice(bridge, '选择要检查的设备', undefined, true);
      if (!selected) return;
      const config = vscode.workspace.getConfiguration('harmonyosRecorder');
      const app = await vscode.window.showInputBox({ title: '测试应用 bundle 名称', value: config.get<string>('appId', ''),
        validateInput: value => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value) ? null : '请输入有效的应用 bundle 名称' });
      if (!app || this.busy || this.session.state.connected) return;
      const reply = await bridge.request('agent.preflight', {
        deviceId: selected, appId: app, commands: ['launchApp', 'tapOn', 'assertVisible'],
        abilityName: config.get<string>('abilityName', '').trim() || undefined,
        moduleName: config.get<string>('moduleName', '').trim() || undefined,
      });
      if (!object(reply) || reply.protocol !== 'maestro.harmonyos.agent' || reply.schemaVersion !== 1 ||
          reply.kind !== 'preflight' || !object(reply.data) || !Array.isArray(reply.data.checks) ||
          !['ready', 'unknown', 'blocked'].includes(String(reply.data.readiness))) throw new Error('CLI 未返回有效的只读预检结果。');
      this.output.appendLine(`运行预检 · ${reply.data.readiness}`);
      for (const check of reply.data.checks) {
        if (object(check)) this.output.appendLine(`[${check.status}] ${check.name} (${check.code}) ${check.message}`);
      }
      this.output.show(true);
    } finally { await bridge.dispose(); }
  }

  async connect(): Promise<void> {
    this.open();
    if (this.busy) throw new Error('请等待当前操作完成。');
    if (this.session.state.connected) throw new Error('设备已连接，若要切换设备请先断开。');
    const attempt = ++this.connectionAttempt;
    const check = () => { if (attempt !== this.connectionAttempt) throw new OperationStopped(); };
    this.connecting = true; this.render();
    try {
      const root = await this.workspaceRoot();
      check();
      await this.bridge?.dispose();
      check();
      const launch = await javaLaunch(root, this.settings(), ['harmonyos-bridge']);
      check();
      this.bridge = new BridgeClient(launch, text => this.output.append(text));
      const chosen = await this.chooseDevice(this.bridge, '选择本次操作的鸿蒙设备');
      check();
      if (!chosen) return;
      await this.verifyBeforeUse(root, this.settings(), chosen, this.bridge);
      check();
      const app = await editor.app(this.session.state.appId, check);
      check();
      if (!app) return;
      const artifactsDir = await createRunDirectory(root, 'capture');
      check();
      await this.session.connect(this.bridge, { deviceId: chosen, ...app, artifactsDir });
    } finally {
      if (attempt === this.connectionAttempt) {
        this.connecting = false;
        if (!this.session.state.connected) { const bridge = this.bridge; this.bridge = undefined; await bridge?.dispose(); }
        this.render();
      }
    }
  }
  async save(): Promise<void> {
    if (this.busy) throw new Error('请等待当前操作完成后保存。');
    if (!this.session.state.steps.length) throw new Error('请先录制至少一个步骤。');
    const root = await this.workspaceRoot();
    const destination = await editor.save(path.join(root, 'recorded-flow.yaml'));
    if (!destination) return;
    await saveRecordedFlow(destination, this.session.yaml());
  }
  async replay(stepTrace = false): Promise<void> {
    const connection = this.session.replayConnection;
    if (!connection || !this.session.state.steps.length) throw new Error('请先录制至少一个步骤。');
    await this.prepare(async root => ({ root, connection, input: { yaml: this.session.yaml(), stepTrace }, tools: this.settings() }));
  }
  registerDebugger(): void {
    registerFlowDebugger(this.context, {
      change: () => this.render(),
      stop: async debug => { if (this.activeDebug === debug) await this.stop(); },
      run: async (file, device, debug, session) => {
        this.trusted();
        if (this.activeDebug || this.busy) throw new Error('请先结束当前设备操作。');
        const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri.fsPath;
        if (!root) throw new Error('请先打开包含入口 Flow 的本地工作区。');
        this.activeDebug = debug;
        this.debugSession = session;
        try {
          const ticket = this.failureLaunch;
          this.failureLaunch = undefined;
          const previous = this.run;
          let target: Awaited<ReturnType<typeof failureDebugPlan>> | undefined;
          if (session.configuration.failureTarget !== undefined) {
            if (!ticket || session.configuration.failureTarget !== ticket.id || !previous) throw new Error('请从本轮执行报告重新发起调试。');
            target = await failureDebugPlan(previous, ticket.id, ticket.step, ticket.completed);
            if (this.run !== previous || pathKey(root) !== pathKey(previous.request.root) ||
                pathKey(file) !== pathKey(target.entry) || device !== target.device) throw new Error('调试入口或目标设备已变化。');
            debug.stopBeforeFailure(target.route);
          }
          await this.prepare(async (dir, bridge) => {
            const request = await this.flowRequest(dir, [file], device, bridge);
            const stepTrace = session.configuration.fromPanel === true && session.configuration.stepTrace === true;
            if (request) request.input.stepTrace = stepTrace;
            if (!target || !request || !previous) return request;
            if (request.connection.deviceId !== target.device) throw new Error('请先连接原设备。');
            return { ...request, connection: previous.request.connection,
              input: { ...previous.request.input, stepTrace, previousAttemptId: target.previous } };
          }, root, target?.verify, debug);
          if (this.run?.debug === debug) return { status: this.run.status, released: this.run.releaseConfirmed };
        } finally { this.activeDebug = undefined; this.debugSession = undefined; }
      },
    });
  }

  async pickFlow(withHap = false, stepTrace = false): Promise<void> {
    await this.prepare(async root => {
      const selected = await vscode.window.showOpenDialog({
        defaultUri: vscode.Uri.file(root), canSelectFiles: true, canSelectFolders: true, canSelectMany: false,
        filters: { YAML: ['yaml', 'yml'] }, openLabel: '选择 YAML 或套件目录',
      });
      if (selected?.[0]?.scheme !== 'file') return;
      const request = await this.flowRequest(root, [selected[0].fsPath]);
      if (request) request.input.stepTrace = stepTrace;
      if (!request || !withHap) return request;
      return this.confirmHap(request);
    });
  }

  private async confirmHap(request: RunRequest): Promise<RunRequest | undefined> {
    this.trusted();
    // Never accept a file name or a replacement policy from workspace settings or the webview.
    const setting = vscode.workspace.getConfiguration('harmonyosRecorder').inspect<unknown>('hapPreparation')?.globalValue;
    const config = await readHapSetting(setting);
    const label = config.replace ? '确认允许覆盖并运行' : '仅新安装并运行';
    if (this.preparationCancelled || this.disposed) return;
    const answer = await vscode.window.showWarningMessage(
      config.replace ? '将允许替换设备上的同名测试应用。' : '将在测试前安装 HAP。已安装同名应用时停止。', {
        modal: true,
        detail: [
          '设备  ' + request.connection.deviceId, '应用  ' + config.bundleId,
          'versionCode  ' + config.versionCode, 'HAP  ' + config.file, 'SHA-256  ' + config.sha256,
          '只有准备、清理和执行前复核都成功才运行。不会自动卸载或回退安装。',
        ].join('\n'),
      }, label);
    if (answer !== label || this.preparationCancelled || this.disposed) return;
    return { ...request, input: { ...request.input, hapPreparation: config } };
  }

  private async flowRequest(root: string, files: string[], device?: string, debugBridge?: BridgeClient): Promise<RunRequest | undefined> {
    const uri = vscode.Uri.file(root);
    const tools = this.settings(uri);
    const [flowPath, ...additionalFlows] = files;
    if (!flowPath) throw new Error('没有选中的可运行 Flow。');
    await assertSavedFlowInputs(files.length === 1 ? flowPath : files, { root, tools }, this.preparingInputs?.signal);
    if (this.preparationCancelled || this.disposed) return;
    const config = vscode.workspace.getConfiguration('harmonyosRecorder', uri);
    const previous = this.session.state.connected ? this.session.replayConnection : undefined;
    let deviceId = previous?.deviceId;
    if (device && deviceId && device !== deviceId) throw new Error('当前录制设备和目标设备不同，请先断开录制会话。');
    if (!deviceId || debugBridge) {
      const discovery = debugBridge ?? new BridgeClient(await javaLaunch(root, tools, ['harmonyos-bridge']), text => this.output.append(text));
      try {
        deviceId = await this.chooseDevice(discovery, '选择运行设备', deviceId ?? device, false, !!debugBridge);
      } finally { if (!debugBridge) await discovery.dispose(); }
    }
    if (!deviceId) return;
    if (this.run?.request.connection.deviceId === deviceId && !await this.run.canReuseDevice()) {
      throw new Error('未确认上一轮设备释放，无法运行。请先核对设备会话。');
    }
    const env = config.get<string[]>('flowEnvironment', []);
    if (!Array.isArray(env) || env.some(entry => typeof entry !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*=[^\0]*$/.test(entry))) {
      throw new Error('flowEnvironment 必须是 NAME=VALUE 格式的字符串数组。');
    }
    const connection: Connection = { deviceId, appId: '', abilityName: config.get<string>('abilityName', '').trim() || undefined,
      moduleName: config.get<string>('moduleName', '').trim() || undefined, artifactsDir: root };
    return { root, tools, connection, input: { flowPath, additionalFlows, env: [...env] } };
  }

  private async startPlanned(plan: PlannedRun, stepTrace = false): Promise<InteractiveRun | undefined> {
    this.trusted();
    const { state, selection, token, previous } = plan;
    const root = state.folder.uri.fsPath;
    if (selection.partial && !previous && !plan.confirmedRecommendation) {
      const answer = '确认独立执行';
      const choice = await vscode.window.showWarningMessage('仅运行选中的 ' + selection.entries.length + ' 个入口？', {
        modal: true, detail: '请确认这些用例不需要其他入口准备状态。含录屏的用例仍会录屏。\n' +
          selection.entries.slice(0, 8).join('\n'),
      }, answer);
      if (choice !== answer) return;
    }
    if (token?.isCancellationRequested) return;
    if (this.busy) throw new Error('请等待当前操作完成。');
    const original = this.run;
    const cancel = token?.onCancellationRequested(() => { void this.stop().catch(error => this.output.appendLine(errorMessage(error))); });
    try {
      await this.prepare(async () => {
        const signal = this.preparingInputs?.signal;
        await this.impact.verify(state, signal);
        if (previous) {
          const checked = await reviewRun(root, previous.attempt);
          if (checked.inputHash !== previous.inputHash || checked.deviceId !== previous.deviceId ||
              checked.attempt.attemptId !== previous.attempt.attemptId) throw new Error('原报告已变化，取消复测。');
          const current = failureSelection(root, state.report.suites, checked, selection.entries[0]);
          if (JSON.stringify(current) !== JSON.stringify(selection)) throw new Error('复测范围已改变。');
        }
        const request = await this.flowRequest(root, selection.files.map(f => path.resolve(root, f)), plan.deviceId);
        if (!request || token?.isCancellationRequested) return;
        if (state.stale) throw new Error('套件已变更，请刷新后重试。');
        if (stepTrace) request.input.stepTrace = true;
        if (state.query.since) request.input.gitSelection = true;
        if (previous) request.input.previousAttemptId = previous.attempt.attemptId;
        return request;
      }, root, () => {
        if (state.stale || token?.isCancellationRequested) throw new Error('已取消或套件已变化，未启动执行。');
      });
      if (!this.run || this.run === original) return;
      this.plans.set(this.run, { state, selection, deviceId: this.run.request.connection.deviceId, previous });
      return this.run;
    } finally { cancel?.dispose(); }
  }

  async rerun(stepTrace = false): Promise<void> {
    const previous = this.run;
    if (!previous || !await previous.canRepeat() || previous !== this.run) throw new Error('未确认上一轮结果或设备释放，无法重跑。');
    const plan = this.plans.get(previous);
    if (plan) {
      if (plan.state.stale) throw new Error('原套件已变化，请刷新后重新选择要运行的入口。');
      await this.startPlanned(plan, stepTrace);
      return;
    }
    const request = previous.request;
    await this.prepare(async () => {
      const inputs = replayInputs(request.input);
      if (inputs) await assertSavedFlowInputs(inputs, request, this.preparingInputs?.signal);
      const next = { ...request, input: { ...request.input, stepTrace, previousAttemptId: previous.attempt?.attemptId } };
      return request.input.hapPreparation ? this.confirmHap(next) : next;
    });
  }
  private async prepare(makeRequest: (root: string, debugBridge?: BridgeClient) => Promise<RunRequest | void>, preferredRoot?: string, verify?: (signal: AbortSignal) => void | Promise<void>, debug?: FlowDebug): Promise<void> {
    if (this.busy) throw new Error('请等待当前操作完成。');
    this.open(!!debug);
    this.preparingRun = true;
    this.preparationCancelled = false;
    this.preparingInputs = new AbortController();
    this.render();
    let discovery: BridgeClient | undefined;
    try {
      const root = preferredRoot ?? await this.workspaceRoot();
      if (debug) {
        const tools = this.settings(vscode.Uri.file(root));
        discovery = new BridgeClient(await javaLaunch(root, tools, ['harmonyos-bridge']), text => this.output.append(text));
      }
      const request = await makeRequest(root, discovery);
      if (!request || this.preparationCancelled || this.disposed) return;
      await this.session.disconnect();
      const bridge = this.bridge;
      this.bridge = undefined;
      await bridge?.dispose();
      if (this.preparationCancelled || this.disposed) return;
      await this.verifyBeforeUse(request.root, request.tools, request.connection.deviceId, discovery);
      await discovery?.dispose();
      discovery = undefined;
      if (this.preparationCancelled || this.disposed) return;
      const run = new InteractiveRun(request, () => { this.render(); this.decorate(); }, text => this.output.append(text),
        () => this.panel?.visible === true, debug);
      this.run = run;
      run.previewEnabled = !!debug;
      this.clearEvidence();
      this.highlightRequest = '';
      const inputs = replayInputs(request.input);
      this.runTask = run.execute(inputs ? async signal => {
        await assertSavedFlowInputs(inputs, request, signal);
        await verify?.(signal);
      } : undefined);
    } catch (error) {
      if (!(this.preparationCancelled && error instanceof Error && error.name === 'AbortError')) throw error;
    } finally {
      await discovery?.dispose();
      this.preparingInputs = undefined;
      this.preparingRun = false;
      this.render();
    }
    await this.touchTask;
    await this.runTask;
  }
  async stop(): Promise<void> {
    if (this.touch) { await this.stopTouch(); return; }
    if (this.run?.active) { await this.run.stop(); return; }
    if (this.preparingRun) { this.preparationCancelled = true; this.preparingInputs?.abort(); return; }
    ++this.connectionAttempt; this.connecting = false;
    const bridge = this.bridge; this.bridge = undefined;
    await this.session.stop(bridge);
  }
  private async showReplayFailure(stepId?: string): Promise<void> {
    const run = this.run;
    const failure = run?.attempt ?? this.session.state.replayFailure;
    if (!failure || this.busy) return;
    const request = ++this.evidenceRequest;
    const legacy = this.session.state.replayFailure;
    const { links, message } = await stepDetail(failure, run, stepId);
    if (request !== this.evidenceRequest || run !== this.run || (!run && legacy !== this.session.state.replayFailure) || this.busy) return;
    this.evidenceLinks = links;
    await this.panel?.webview.postMessage({ ...message, request });
  }
  private clearEvidence(): void {
    ++this.evidenceRequest;
    this.evidenceLinks = [];
    void this.panel?.webview.postMessage({ type: 'clearEvidence', request: this.evidenceRequest });
  }
  async calibrate(): Promise<void> {
    await pickCalibration(this.context, uri => this.settings(uri));
  }
  async pickBaseline(): Promise<void> {
    const filters = { PNG: ['png'] };
    const selected = await vscode.window.showOpenDialog({
      openLabel: '选择用作基准的 PNG', canSelectMany: false, filters,
    });
    const source = selected?.[0];
    if (!source) return;
    if (source.scheme !== 'file') throw new Error('请选择本地 PNG。');
    const folder = await this.workspaceRoot();
    const destination = await vscode.window.showSaveDialog({
      title: '将 PNG 另存为视觉基准', filters, defaultUri: vscode.Uri.file(path.join(folder, 'baseline.png')),
    });
    if (!destination) return;
    if (destination.scheme !== 'file') throw new Error('请将视觉基准保存为本地 PNG。');
    if ((await openFileDocuments(destination.fsPath, true)).length) throw new Error('目标文件有未保存的编辑，请另选路径。');
    const saved = await saveBaseline(source.fsPath, destination.fsPath, async () =>
      await vscode.window.showWarningMessage('确认覆盖已有视觉基准？',
        { modal: true, detail: destination.fsPath }, '覆盖基准') === '覆盖基准');
    if (saved) void vscode.window.showInformationMessage(`已保存视觉基准 ${destination.fsPath}`);
  }
  private get exportableAttempt() {
    const run = this.run;
    if (!run || run.active) return;
    return run.attempt;
  }
  private async exportEvidence(): Promise<void> {
    const attempt = this.exportableAttempt;
    if (!attempt || this.busy || this.exportingEvidence) return;
    this.exportingEvidence = true;
    this.render();
    try {
      if (!await localFile(attempt.attemptDir, 'agent-manifest.json')) {
        throw new Error('本轮没有完整的证据清单，可从「打开本轮产物」查看原始日志。');
      }
      const destination = await vscode.window.showSaveDialog({
        title: '导出本轮证据或运行摘要',
        defaultUri: vscode.Uri.file(path.join(attempt.artifactsDir, `maestro-evidence-${attempt.attemptId}.html`)),
        filters: { HTML: ['html'], ZIP: ['zip'], 'CI 摘要': ['json'] },
      });
      if (!destination) return;
      if (destination.scheme !== 'file') throw new Error('请将证据包保存到本地文件。');
      const file = vscode.Uri.joinPath(this.context.extensionUri,
        'dist', 'evidence-report', 'scripts', 'export-run-evidence.mjs');
      const { exportRunEvidence } = await import(pathToFileURL(file.fsPath).href);
      const report = await exportRunEvidence(attempt.attemptDir, destination.fsPath);
      this.output.appendLine(`已导出证据：${report}`);
      void vscode.window.showInformationMessage(report.toLowerCase().endsWith('.json') ? '已导出本轮运行摘要。' : '已导出本轮证据。');
    } finally {
      this.exportingEvidence = false;
      this.render();
    }
  }
  private async openEvidence(index: unknown, request: unknown): Promise<void> {
    if (request !== this.evidenceRequest || typeof index !== 'number' || !Number.isInteger(index)) return;
    const picked = this.evidenceLinks[index];
    if (!picked || this.busy) return;
    await openReplayLink(picked);
  }
  async shutdown(): Promise<void> {
    await this.stop().catch(error => this.output.appendLine(errorMessage(error)));
    await this.touchTask;
    await this.runTask;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    void this.stop().catch(() => undefined);
    this.activeLine.dispose();
    for (const listener of this.editorListeners) listener.dispose();
    for (const { job } of this.syntaxChecks.values()) job.abort();
    this.syntaxChecks.clear();
    this.syntaxDiagnostics.dispose();
    this.output.dispose();
  }
  private sourceBytes(attempt: string, source: StepSource): Promise<Buffer | undefined> {
    const cached = this.liveSource;
    if (cached && cached.attempt === attempt && cached.snapshot === source.snapshot) return cached.bytes;
    const bytes = sourceSnapshot(attempt, source).then(file => file ? boundedRead(file, 4 * 1024 * 1024) : undefined);
    this.liveSource = { attempt, snapshot: source.snapshot, bytes };
    // A just-started Flow can announce its source before the snapshot is visible.
    const forget = () => { if (this.liveSource?.bytes === bytes) this.liveSource = undefined; };
    void bytes.then(value => { if (!value) forget(); }, forget);
    return bytes;
  }
  private decorate(): void {
    void this.decorateCurrent(++this.decorationRevision).catch(error => this.output.appendLine(errorMessage(error)));
  }
  private async decorateCurrent(revision: number): Promise<void> {
    const run = this.run, attempt = run?.attempt;
    const step = run?.active && !run.debug ? run.progress.current : undefined;
    const source = step?.source;
    const bytes = source && attempt ? await this.sourceBytes(attempt.attemptDir, source) : undefined;
    if (this.disposed || revision !== this.decorationRevision) return;
    let visible = false;
    for (const editor of vscode.window.visibleTextEditors) {
      const document = editor.document;
      const snapshot = attempt && source ? path.join(attempt.attemptDir, source.snapshot) : undefined;
      const match = source && snapshot && document.uri.scheme === 'file' &&
        await matchesDocumentPath(document.uri.fsPath, source.identity, snapshot);
      if (this.disposed || revision !== this.decorationRevision) return;
      const lineNo = match && bytes && source ? verifiedYamlLine(bytes, document.getText(), source.offset, source.sha256) : undefined;
      if (step && lineNo !== undefined) {
        visible = true;
        const line = document.lineAt(lineNo).range;
        editor.setDecorations(this.activeLine, [line]);
        if (this.highlightRequest !== step.id) editor.revealRange(line, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      } else editor.setDecorations(this.activeLine, []);
    }
    if (bytes && source && this.highlightRequest !== step.id && this.panel?.visible) {
      this.highlightRequest = step.id;
      if (!visible) await this.showSource(source, true);
    }
  }
  private async showSource(source: StepSource, follow = false): Promise<void> {
    const run = this.run, attempt = run?.attempt;
    if (!attempt) return;
    const bytes = await this.sourceBytes(attempt.attemptDir, source);
    if (!bytes) return;
    const current = () => this.run === run && (!follow || (run.active && run.progress.current?.source === source));
    const snapshot = await sourceSnapshot(attempt.attemptDir, source);
    for (const file of [source.identity, snapshot]) {
      if (!current() || !file) return;
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file)).then(value => value, () => undefined);
      if (!document || !current()) continue;
      const line = verifiedYamlLine(bytes, document.getText(), source.offset, source.sha256);
      if (line === undefined) continue;
      await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: follow,
        preview: follow, selection: document.lineAt(line).range });
      this.decorate();
      return;
    }
  }
  private refreshSource(force = false, frameIndex?: number): void {
    const panel = this.panel;
    if (!panel) return;
    void this.panelSource.update(this.run, message => {
      if (this.panel === panel) void panel.webview.postMessage(message);
    }, source => vscode.debug.breakpoints.flatMap(bp =>
      bp instanceof vscode.SourceBreakpoint && bp.enabled && !bp.condition && !bp.hitCondition && !bp.logMessage &&
      pathKey(bp.location.uri.fsPath) === pathKey(source.file) ? [bp.location.range.start.line + 1] : []),
    frameIndex, force).catch(error => this.output.appendLine(errorMessage(error)));
  }

  private async message(message: unknown): Promise<void> {
    if (!object(message) || !string(message.type, 30)) throw new Error('无效的面板消息。');
    if (this.archives.active && !['closeTrace','openTrace','listTraces','reportStep','ready'].includes(message.type)) {
      throw new Error('请先退出历史回看。');
    }
    switch (message.type) {
      case 'listTraces':
        this.trusted();
        if (!this.busy) await this.panel?.webview.postMessage(await this.archives.list(await this.workspaceRoot()));
        return;
      case 'openTrace':
        this.trusted();
        if (this.busy || this.session.state.connected) throw new Error('请结束录制或运行后回看历史。');
        if (await this.archives.open(await this.workspaceRoot(),message.name,() => !this.busy && !this.session.state.connected && !!this.panel)) {
          this.clearEvidence(); this.render();
        }
        return;
      case 'closeTrace':
        this.archives.clear(); this.clearEvidence(); this.render(); return;
      case 'ready': this.displayedRecording = undefined; this.render(); this.refreshSource(true); return;
      case 'debugStep':
      case 'debugFailure': {
        this.trusted();
        if (this.busy || this.activeDebug || !this.run || message.confirmed !== true) return;
        const previous = this.run;
        const completed = message.type === 'debugStep';
        if (typeof message.stepId !== 'string') return;
        const plan = await failureDebugPlan(previous, message.runId, message.stepId, completed);
        const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(plan.entry));
        if (!folder || pathKey(folder.uri.fsPath) !== pathKey(previous.request.root)) throw new Error('请打开原工作区。');
        await assertSavedFlowInputs(plan.entry, previous.request);
        if (this.busy || this.activeDebug || this.run !== previous) return;
        const ticket = this.failureLaunch = { id: previous.viewId, step: message.stepId, completed };
        try {
          if (await vscode.debug.startDebugging(folder, { type: 'maestro-harmonyos', name: completed ? '调试到所选步骤' : '调试到失败步骤',
            request: 'launch', flow: plan.entry, deviceId: plan.device, stopOnEntry: false,
            fromPanel: true, stepTrace: message.stepTrace === true, failureTarget: ticket.id })) return;
          throw new Error('调试未启动，请检查调试控制台。');
        } catch (error) {
          if (this.failureLaunch === ticket) this.failureLaunch = undefined;
          throw error;
        }
      }
      case 'debugFile': {
        if (this.busy) return;
        const root = await this.workspaceRoot();
        const uri = await editor.debugFile(root);
        if (uri && !this.busy) await vscode.commands.executeCommand('harmonyosRecorder.debugFlow', uri, true, message.stepTrace === true);
        return;
      }
      case 'debugControl': {
        const action = panelCommand(this.run, message.runId, message.seq, message.action);
        if (this.debugSession && this.activeDebug === this.run?.debug) {
          await this.debugSession.customRequest(action, { threadId: 1, workbenchSeq: message.seq });
        }
        return;
      }
      case 'debugSource':
      case 'breakpoint': {
        const frame = activeFrame(this.run, message.runId, message.seq, message.index);
        if (!frame) return;
        if (message.type === 'debugSource') { this.refreshSource(true, Number(message.index)); return; }
        const line = message.line;
        if (typeof line !== 'number' || !frame.source.lines.has(line)) return;
        const matching = vscode.debug.breakpoints.filter(bp => bp instanceof vscode.SourceBreakpoint &&
          pathKey(bp.location.uri.fsPath) === pathKey(frame.source.file) && bp.location.range.start.line === line - 1);
        if (matching.some(bp => !!bp.condition || !!bp.hitCondition || !!bp.logMessage || !bp.enabled)) {
          throw new Error('请在编辑器中管理已停用或带条件的断点。');
        }
        if (matching.length) vscode.debug.removeBreakpoints(matching);
        else vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(
          vscode.Uri.file(frame.source.file), new vscode.Position(line - 1, 0)))]);
        return;
      }
      case 'undo': if (!this.busy) this.session.undo(); return;
      case 'connect': await this.connect(); return;
      case 'disconnect': await this.session.disconnect(); return;
      case 'watchSelector': await this.session.watchSelector(message.snapshotId, message.nodeId, message.source, message.clear === true, message.parentNodeId); return;
      case 'refresh': await this.session.refresh(); return;
      case 'inspectWeb': {
        const snapshot = this.session.state.snapshot;
        if (this.busy || !this.bridge || snapshot?.webContext?.status !== 'READY' || snapshot.snapshotId !== message.snapshotId) return;
        this.checkingWeb = true;
        this.webCheck = undefined;
        this.render();
        try {
          const result = await this.bridge.request('inspectWeb', { snapshotId: snapshot.snapshotId });
          if (this.session.state.snapshot === snapshot) this.webCheck = result;
        } finally {
          this.checkingWeb = false;
          this.render();
        }
        return;
      }
      case 'action': await this.session.action(message.action); return;
      case 'acceptHint':
      case 'dismissHint':
        if (!this.busy) await this.session.respondToHint(message.snapshotId, message.type === 'acceptHint');
        return;
      case 'groupRepeated':
        if (!this.busy && typeof message.enabled === 'boolean') this.session.setGrouping(message.enabled);
        return;
      case 'touchHints':
        if (!this.busy && typeof message.enabled === 'boolean') { this.touchHints = message.enabled; this.render(); }
        return;
      case 'previewSelector':
      case 'copySelector': {
        const snapshot = this.session.state.snapshot;
        if (this.busy || !snapshot || snapshot.snapshotId !== message.snapshotId) return;
        if (!this.bridge) return;
        const preview = await selectorChoices(this.bridge, snapshot, message.nodeId);
        if (!preview || this.busy || this.session.state.snapshot !== snapshot) return;
        const { candidates } = preview;
        if (message.type === 'copySelector') {
          const match = candidates.find(candidate => candidate.yaml === message.yaml && candidate.unique);
          if (match) {
            await vscode.env.clipboard.writeText(match.yaml);
            void vscode.window.showInformationMessage('已复制 Maestro 选择器。');
          }
        } else {
          await this.panel?.webview.postMessage(preview);
        }
        return;
      }
      case 'startTouch': await this.startTouch(); return;
      case 'stopTouch': await this.stopTouch(); return;
      case 'replayTouch': await this.replayTouch(); return;
      case 'checkSyntax': await this.checkSyntax(); return;
      case 'calibrate': await this.calibrate(); return;
      case 'saveBaseline': await this.pickBaseline(); return;
      case 'checkTouchSyntax': await this.checkSyntax(this.touchFlow?.input.flowPath); return;
      case 'save': await this.save(); return;
      case 'replay': await this.replay(message.stepTrace === true); return;
      case 'runFile': await this.pickFlow(false, message.stepTrace === true); return;
      case 'runFileWithHap': await this.pickFlow(true, message.stepTrace === true); return;
      case 'history': await this.tests.history(); return;
      case 'rerun': await this.rerun(message.stepTrace === true); return;
      case 'runPreview':
        if (this.run?.active && typeof message.enabled === 'boolean') {
          this.run.previewEnabled = message.enabled;
          await this.run.syncPreview();
          this.render();
        }
        return;
      case 'reportStep':
      case 'runStep': {
        if (this.archives.active) {
          const request = ++this.evidenceRequest;
          const data = await this.archives.evidence(message.runId,message.id);
          if (data && request === this.evidenceRequest && !this.busy) await this.panel?.webview.postMessage({...data,request});
          return;
        }
        if (message.runId && message.runId !== this.run?.viewId) return;
        const step = this.run?.progress.steps.find(item => item.id === message.id);
        if (message.type === 'runStep' && step?.source && step.state !== '失败') await this.showSource(step.source);
        if (step && !this.busy) await this.showReplayFailure(step.id);
        return;
      }
      case 'replayFailure': await this.showReplayFailure(); return;
      case 'exportEvidence': await this.exportEvidence(); return;
      case 'openEvidence': await this.openEvidence(message.index, message.request); return;
      case 'stop': await this.stop(); return;
      case 'clear':
        if (!this.session.state.steps.length || await vscode.window.showWarningMessage('清空当前录制步骤？已保存的 YAML 文件不受影响。', { modal: true }, '清空') === '清空') this.session.clear();
        return;
      case 'artifacts':
        const directory = this.run?.attempt?.artifactsDir ?? this.session.state.artifactsDir;
        if (directory) await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(directory));
        return;
      default: throw new Error('未知面板操作。');
    }
  }
  private render(): void {
    const panel = this.panel;
    if (!panel) return;
    const state = this.session.state, { steps } = state;
    if (this.busy || state.connected) this.archives.clear();
    if (!state.snapshot || (object(this.webCheck) && this.webCheck.snapshotId !== state.snapshot.snapshotId)) this.webCheck = undefined;
    const recording = this.displayedRecording;
    const recordingChanged = !recording || recording.appId !== state.appId || recording.count !== steps.length ||
      recording.steps !== steps || recording.groupRepeated !== state.groupRepeated;
    const sent = panel.webview.postMessage({
      ...workbenchState(this.session, this.run, {
        visible: panel.visible, busy: this.busy, includeYaml: recordingChanged,
        webCheck: this.webCheck, checkingWeb: this.checkingWeb, exporting: this.exportingEvidence,
        preparing: this.connecting ? '连接中' : this.preparingRun && !this.run?.active ? '准备运行' : undefined,
        project: this.root ? path.basename(this.root) : vscode.workspace.workspaceFolders?.[0]?.name,
      }),
      ...this.archives.presentation(),
      touchHints: this.touchHints,
      touch: { active: !!this.touch, stopping: this.touchStopped, status: this.touchStatus, canReplay: !!this.touchFlow },
    });
    this.refreshSource();
    if (recordingChanged) {
      const update = this.displayedRecording = { appId: state.appId, count: steps.length, steps, groupRepeated: state.groupRepeated };
      void sent.then(delivered => {
        if (!delivered && this.displayedRecording === update) this.displayedRecording = undefined;
      });
    }
  }
}
