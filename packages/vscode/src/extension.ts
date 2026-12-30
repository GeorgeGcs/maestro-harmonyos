import * as vscode from 'vscode';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { BridgeClient } from './bridge';
import { readHapSetting } from './hap-preparation';
import { queryDeviceChoices, requireSelectable, reserveTouch } from './device-reservation';
import { checkFlowSyntax, createRunDirectory, javaLaunch, ReplayInput, replayInputs, suiteInputs, ToolSettings } from './launcher';
import { Connection, object, string } from './protocol';
import { RecorderSession, OperationStopped, errorMessage } from './session';
import { boundedRead, localFile, logTail, replayEvidence, replayFileHash, ReplayEvidenceLink, stepImages, verifiedYamlLine } from './replay-evidence';
import { openReplayLink } from './evidence-editor';
import { saveBaseline } from './visual-baseline';
import { pickCalibration } from './calibration-view';
import { InteractiveRun, RunRequest } from './interactive-run';
import { registerFlowDebugger } from './flow-debug-adapter';
import type { FlowDebug } from './flow-debug';
import { sourceSnapshot, StepSource } from './live-trace';
import { coordinateTaps, importTouchRecording, TouchLayouts } from './touch-import';
import { TouchRecording, verifyTouchIdle } from './touch-recording';
import { preferredChoice, previewSelectors, readSelectorPreview, selectionNote } from './selector-preview';
import { webHint } from './web-context';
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
  private readonly plans = new WeakMap<InteractiveRun, PlannedRun>();
  private runTask?: Promise<void>;
  private evidenceLinks: ReplayEvidenceLink[] = [];
  private evidenceRequest = 0;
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
      this.output.appendLine(errorMessage(error));
      void vscode.window.showErrorMessage(errorMessage(error));
      this.render();
    }
  }
  open(beside = false): void {
    this.trusted();
    if (this.panel) { this.panel.reveal(undefined, beside); return; }
    this.panel = vscode.window.createWebviewPanel('harmonyosRecorder', '鸿蒙流程录制',
      beside ? { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true } : vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')] });
    this.panel.webview.html = this.html(this.panel.webview);
    this.panel.webview.onDidReceiveMessage(message => { void this.handle(() => this.message(message)); });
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
    const chosen = requested ? devices.find(d => d.label === requested) : await vscode.window.showQuickPick(devices, { placeHolder });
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
        recorder = new TouchRecording(this.hdc(tools), deviceId, appId,
          () => { if (!this.touchStopped) { this.touchStatus = '正在录制，请在测试应用内点击或滑动。'; this.render(); } },
          count => { if (!this.touchStopped) { this.touchStatus = `正在录制 · 已识别 ${count} 次点击或滑动`; this.render(); } },
          error => this.output.appendLine(errorMessage(error)),
          (events, layouts) => this.archiveTouch(artifactsDir, events, layouts), reservation.token);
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
  private hdc(tools: ToolSettings): string {
    return tools.hdcPath || process.env.MAESTRO_HARMONYOS_HDC || 'hdc';
  }
  private async archiveTouch(directory: string, events: Buffer, layouts: TouchLayouts): Promise<void> {
    await fs.writeFile(path.join(directory, 'uitest-record.log'), events, { flag: 'wx', flush: true });
    if (layouts.initial || Object.keys(layouts.after).length) {
      await fs.writeFile(path.join(directory, 'uitest-layouts.json'), JSON.stringify({
        schemaVersion: 1, recordSha256: replayFileHash(events), layouts,
      }), { flag: 'wx', flush: true });
    }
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
    let savedFile: string | undefined;
    const result = await verifyTouchIdle(this.hdc(tools), deviceId, async (events, layouts) => {
      const directory = await createRunDirectory(root, 'touch-recovery');
      savedFile = path.join(directory, 'uitest-record.log');
      await this.archiveTouch(directory, events, layouts);
      this.output.appendLine(`恢复的 UITest 记录：${savedFile}`);
    }, owner);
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
      const config = vscode.workspace.getConfiguration('harmonyosRecorder');
      const appId = await vscode.window.showInputBox({ title: '测试应用 bundle 名称', value: this.session.state.appId || config.get<string>('appId', ''), ignoreFocusOut: true,
        validateInput: value => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value) ? null : '请输入 bundle 名称，例如 org.example.app' });
      check();
      if (!appId) return;
      const abilityName = await vscode.window.showInputBox({ title: '启动 Ability', value: config.get<string>('abilityName', ''), ignoreFocusOut: true,
        placeHolder: '留空自动查找，也可填写 Ability 名称',
        validateInput: value => !value.trim() || /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value.trim()) ? null : '请输入有效的 Ability 名称' });
      check();
      if (abilityName === undefined) return;
      const moduleName = config.get<string>('moduleName', '').trim() || undefined;
      if (moduleName && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(moduleName)) throw new Error('moduleName 配置无效。');
      const artifactsDir = await createRunDirectory(root, 'capture');
      check();
      await this.session.connect(this.bridge, { deviceId: chosen, appId, abilityName: abilityName.trim() || undefined, moduleName, artifactsDir });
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
    const destination = await vscode.window.showSaveDialog({ title: '保存标准 Maestro YAML', defaultUri: vscode.Uri.file(path.join(root, 'recorded-flow.yaml')), filters: { YAML: ['yaml', 'yml'] } });
    if (!destination) return;
    await saveRecordedFlow(destination, this.session.yaml());
  }
  async replay(): Promise<void> {
    const connection = this.session.replayConnection;
    if (!connection || !this.session.state.steps.length) throw new Error('请先录制至少一个步骤。');
    await this.prepare(async root => ({ root, connection, input: { yaml: this.session.yaml() }, tools: this.settings() }));
  }
  registerDebugger(): void {
    registerFlowDebugger(this.context, {
      change: () => this.render(),
      stop: async debug => { if (this.activeDebug === debug) await this.stop(); },
      run: async (file, device, debug) => {
        this.trusted();
        if (this.activeDebug || this.busy) throw new Error('请先结束当前设备操作。');
        const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri.fsPath;
        if (!root) throw new Error('请先打开包含入口 Flow 的本地工作区。');
        this.activeDebug = debug;
        try {
          await this.prepare((dir, bridge) => this.flowRequest(dir, [file], device, bridge), root, undefined, debug);
          if (this.run?.debug === debug) return { status: this.run.status, released: this.run.releaseConfirmed };
        } finally { this.activeDebug = undefined; }
      },
    });
  }

  async pickFlow(withHap = false): Promise<void> {
    await this.prepare(async root => {
      const selected = await vscode.window.showOpenDialog({
        defaultUri: vscode.Uri.file(root), canSelectFiles: true, canSelectFolders: true, canSelectMany: false,
        filters: { YAML: ['yaml', 'yml'] }, openLabel: '选择 YAML 或套件目录',
      });
      if (selected?.[0]?.scheme !== 'file') return;
      const request = await this.flowRequest(root, [selected[0].fsPath]);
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

  private async startPlanned(plan: PlannedRun): Promise<InteractiveRun | undefined> {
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

  async rerun(): Promise<void> {
    const previous = this.run;
    if (!previous || !await previous.canRepeat() || previous !== this.run) throw new Error('未确认上一轮结果或设备释放，无法重跑。');
    const plan = this.plans.get(previous);
    if (plan) {
      if (plan.state.stale) throw new Error('原套件已变化，请刷新后重新选择要运行的入口。');
      await this.startPlanned(plan);
      return;
    }
    const request = previous.request;
    await this.prepare(async () => {
      const inputs = replayInputs(request.input);
      if (inputs) await assertSavedFlowInputs(inputs, request, this.preparingInputs?.signal);
      const next = { ...request, input: { ...request.input, previousAttemptId: previous.attempt?.attemptId } };
      return request.input.hapPreparation ? this.confirmHap(next) : next;
    });
  }
  private async prepare(makeRequest: (root: string, debugBridge?: BridgeClient) => Promise<RunRequest | void>, preferredRoot?: string, verify?: () => void, debug?: FlowDebug): Promise<void> {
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
      this.clearEvidence();
      this.highlightRequest = '';
      const inputs = replayInputs(request.input);
      this.runTask = run.execute(inputs ? async signal => {
        await assertSavedFlowInputs(inputs, request, signal);
        verify?.();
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
    const target = stepId ?? run?.failure;
    const selected = run?.progress.steps.find(step => step.id === target);
    const { links, reason, elapsedMs, elementWaits, transportNotes, faultSummaries } = await replayEvidence(failure, target, stepId === undefined);
    const yaml = links.find(link => link.offset !== undefined);
    const log = links.find(link => link.label.startsWith('日志')) ?? links.find(link => link.label === '回放控制台日志');
    const [sourceBytes, previews, logPreview] = await Promise.all([
      yaml ? boundedRead(yaml.file, 4 * 1024 * 1024).catch(() => undefined) : undefined,
      stepImages(links),
      log ? logTail(log).catch(error => errorMessage(error)) : undefined,
    ]);
    if (request !== this.evidenceRequest || run !== this.run || (!run && legacy !== this.session.state.replayFailure) || this.busy) return;
    let source: string | undefined;
    if (yaml && sourceBytes && replayFileHash(sourceBytes) === yaml.sha256) {
      const text = sourceBytes.toString('utf8');
      const line = text.slice(0, yaml.offset).split('\n').length;
      source = text.split('\n').slice(Math.max(0, line - 3), line + 3)
        .map((value, index) => {
          const current = Math.max(1, line - 2) + index;
          return `${current === line ? '▶' : ' '} ${current}  ${value}`;
        }).join('\n');
    }
    this.evidenceLinks = links;
    await this.panel?.webview.postMessage({ type: 'stepEvidence', request, source,
      stepLabel: selected ? `第 ${selected.sequence + 1} 步${selected.tryNo ? ` · 第 ${selected.tryNo} 次尝试` : ''}` : undefined,
      reason: reason ?? (!stepId || stepId === run?.failure ? run?.failureReason : undefined), elapsedMs, elementWaits, transportNotes, faultSummaries,
      log: logPreview,
      ...previews,
      links: links.map(link => link.label) });
  }
  private clearEvidence(): void {
    ++this.evidenceRequest;
    this.evidenceLinks = [];
    void this.panel?.webview.postMessage({ type: 'clearEvidence' });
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
  private async message(message: unknown): Promise<void> {
    if (!object(message) || !string(message.type, 30)) throw new Error('无效的面板消息。');
    switch (message.type) {
      case 'ready': this.displayedRecording = undefined; this.render(); return;
      case 'connect': await this.connect(); return;
      case 'disconnect': await this.session.disconnect(); return;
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
        const node = snapshot.nodes.find(item => item.nodeId === message.nodeId);
        if (!node) return;
        const candidates = snapshot.selectorPreviewVersion === 1
          ? readSelectorPreview(await this.bridge?.request('previewSelector', {
              snapshotId: snapshot.snapshotId, nodeId: node.nodeId,
            }), snapshot, node)
          : previewSelectors(snapshot.nodes, node);
        if (this.busy || this.session.state.snapshot !== snapshot) return;
        if (message.type === 'copySelector') {
          const match = candidates.find(candidate => candidate.yaml === message.yaml && candidate.unique);
          if (match) {
            await vscode.env.clipboard.writeText(match.yaml);
            void vscode.window.showInformationMessage('已复制 Maestro 选择器。');
          }
        } else {
          await this.panel?.webview.postMessage({ type: 'selectorPreview', snapshotId: snapshot.snapshotId, nodeId: node.nodeId,
            candidates, preferred: preferredChoice(node, candidates)?.source, note: selectionNote(node, candidates) });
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
      case 'replay': await this.replay(); return;
      case 'runFile': await this.pickFlow(); return;
      case 'runFileWithHap': await this.pickFlow(true); return;
      case 'history': await this.tests.history(); return;
      case 'rerun': await this.rerun(); return;
      case 'runPreview':
        if (this.run?.active && typeof message.enabled === 'boolean') {
          this.run.previewEnabled = message.enabled;
          await this.run.syncPreview();
          this.render();
        }
        return;
      case 'runStep': {
        const step = this.run?.progress.steps.find(item => item.id === message.id);
        if (step?.source && step.state !== '失败') await this.showSource(step.source);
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
    const { replayFailure, steps, ...state } = this.session.state;
    if (!state.snapshot || (object(this.webCheck) && this.webCheck.snapshotId !== state.snapshot.snapshotId)) this.webCheck = undefined;
    const web = webHint(state.snapshot?.webContext, state.snapshot?.snapshotId, this.webCheck);
    const recording = this.displayedRecording;
    const recordingChanged = !recording || recording.appId !== state.appId || recording.count !== steps.length ||
      recording.steps !== steps || recording.groupRepeated !== state.groupRepeated;
    const sent = panel.webview.postMessage({ type: 'state', ...state, hasReplayFailure: !!replayFailure,
      web, checkingWeb: this.checkingWeb, touchHints: this.touchHints,
      busy: this.busy, stepCount: steps.length, yaml: recordingChanged ? this.session.yaml() : undefined,
      canExportEvidence: !!this.exportableAttempt, exportingEvidence: this.exportingEvidence,
      touch: { active: !!this.touch, stopping: this.touchStopped, status: this.touchStatus, canReplay: !!this.touchFlow },
      run: this.run ? { status: this.run.debug?.paused ? '已暂停' : this.run.status, active: this.run.active, canStop: this.run.active,
        canPreview: this.run.canStop,
        release: this.run.releaseConfirmed, notStarted: this.run.notStarted,
        progress: this.run.progress, failure: this.run.failure, failureReason: this.run.failureReason,
        preview: this.run.previewEnabled, artifacts: !!this.run.attempt,
        frame: this.run.previewEnabled && panel.visible ? this.run.frame : undefined } : undefined });
    if (recordingChanged) {
      const update = this.displayedRecording = { appId: state.appId, count: steps.length, steps, groupRepeated: state.groupRepeated };
      void sent.then(delivered => {
        if (!delivered && this.displayedRecording === update) this.displayedRecording = undefined;
      });
    }
  }
  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(24).toString('hex');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'recorder.js'));
    const geometry = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'geometry.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'recorder.css'));
    return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${css}"><title>鸿蒙流程录制</title></head><body>
<header><h1>鸿蒙流程录制</h1><p>在画面中选择控件，再执行操作。成功步骤会写入标准 YAML。</p></header>
<nav aria-label="会话"><button id="connect">连接设备</button><button id="disconnect">断开</button><button id="refresh">刷新画面</button><button id="launch">启动应用</button><button id="back">返回</button><button id="stop" class="secondary">停止任务</button></nav>
<section id="webContext" hidden><strong id="webTitle"></strong><div id="webDetail" role="status"></div><button id="inspectWeb" class="secondary" hidden>核对网页</button></section>
<section class="flow"><h2>真机触摸录制</h2><div class="row"><button id="startTouch">开始录制</button><button id="stopTouch">停止并生成 YAML</button><button id="checkTouchSyntax">检查录制 YAML</button><button id="replayTouch">回放触摸流程</button></div>
<div class="row recordingOptions"><label><input type="checkbox" id="touchHints"> 将断言建议写成注释</label>
<label><input type="checkbox" id="groupTouch"> 用 repeat 保留重复次数（与面板同步）</label></div>
<p id="touchStatus" role="status"></p></section>
<section class="flow"><h2>运行与证据</h2><div class="row">
<button id="runFile">运行 YAML 或套件</button><button id="runFileWithHap" class="secondary">准备 HAP 后运行</button><button id="checkSyntax" class="secondary">检查 Flow 语法</button><button id="runArtifacts" class="secondary">打开本轮产物</button><button id="rerun">重跑</button><button id="history" class="secondary">历史失败与复测</button><button id="runEvidence" hidden>查看失败证据</button><button id="exportEvidence" class="secondary" hidden>导出证据包</button>
<button id="saveBaseline" class="secondary">将 PNG 另存为视觉基准</button><button id="calibrate" class="secondary">校准视觉断言阈值</button><label><input id="runPreview" type="checkbox"> 预览设备画面</label></div>
<p id="runStatus" role="status">尚未运行</p><p id="runReason" hidden></p><ul id="runFlows"></ul>
<details open><summary>最近步骤</summary><ul id="runSteps"></ul></details>
<section id="stepEvidence" hidden aria-labelledby="evidenceHeading"><h3 id="evidenceHeading">步骤证据</h3><p id="evidenceReason"></p>
<p id="evidenceTiming" hidden></p><ul id="evidenceTransport" aria-label="设备操作与取树" hidden></ul>
<ul id="evidenceWaits" hidden></ul><ul id="evidenceFaults" aria-label="系统故障" hidden></ul><pre id="evidenceSource" hidden></pre>
<div id="comparisonImages" class="gallery" role="group" aria-label="视觉断言对比" hidden></div><p id="comparisonNote" hidden></p>
<div id="evidenceImages" class="gallery" hidden></div><pre id="evidenceLog" aria-label="日志末尾摘要" hidden></pre><div class="row" id="evidenceLinks"></div></section>
<p id="runPreviewStatus" hidden>等待执行过程中的截图。</p><img id="runFrame" alt="最近一次运行截图" hidden></section>
<p id="status" role="status" aria-live="polite">连接手机后开始录制。</p><div class="workspace"><section class="device"><h2>设备画面 <span id="dimensions"></span></h2><p id="empty">连接设备后显示截图。每次操作后自动刷新。</p><div id="imageWrap"><img id="screen" alt="当前鸿蒙设备截图" hidden><div id="highlight" hidden></div><div id="point" hidden></div></div></section>
<section class="controls"><h2>选择与操作</h2>
<section id="assertionHint" aria-label="录制断言建议" hidden><strong>建议检查新页面</strong>
<div id="hintReason" role="status"></div><pre id="hintYaml"></pre>
<div class="row"><button id="acceptHint">验证并加入断言</button><button id="dismissHint" class="secondary">忽略</button></div></section>
<p id="selection">尚未选择控件</p>
<div id="selectorPreview" hidden aria-label="当前控件树中的选择器匹配"><div id="selectorNote" role="status"></div><ul id="selectorCandidates"></ul><button id="copySelector" class="secondary" disabled>复制选择器</button></div>
<div class="row"><button id="tap">点击控件</button><button id="assertNode">断言控件可见</button><button id="coordinate" class="secondary">按所选坐标点击</button></div>
<label for="input">输入文字（先点击输入框）</label><textarea id="input" rows="2" maxlength="8192" placeholder="要输入的文字"></textarea><button id="inputAction">输入并记录</button>
<label for="assertText">可见文字断言</label><input id="assertText" maxlength="8192" placeholder="预期页面文字"><button id="assertTextAction">检查并记录</button>
<div class="row"><label for="direction">滑动方向</label><select id="direction"><option value="UP">向上</option><option value="DOWN">向下</option><option value="LEFT">向左</option><option value="RIGHT">向右</option></select><button id="swipe">滑动</button></div>
<div class="row"><input id="screenshotName" value="recorded-screen" aria-label="截图名称" title="最多 80 位，以字母或数字开头，可使用字母、数字、下划线和短横线，无需扩展名。" maxlength="80"><button id="screenshot">保存截图步骤</button></div>
<details><summary>控件树 <span id="nodeCount"></span></summary><div id="nodes" role="list"></div></details></section></div>
<section class="flow"><div class="row"><h2>已录制流程 <span id="stepCount">0 步</span></h2><button id="save">保存 YAML</button><button id="replay">回放流程</button><button id="replayFailure" hidden>查看回放失败</button><button id="clear" class="secondary">新建流程</button><button id="artifacts" class="secondary">打开产物</button></div>
<label><input type="checkbox" id="groupRepeated"> 把相邻相同的控件点击或滑动写成 repeat（保留执行次数）</label>
<textarea id="yaml" readonly rows="10" aria-label="录制的 YAML"></textarea></section><footer>可用面板记录操作，也可开启真机触摸录制来采集点击和滑动。回放会先释放录制会话，结束后可重新连接。两种方式都不需要开启系统录屏。</footer><script nonce="${nonce}" src="${geometry}"></script><script nonce="${nonce}" src="${script}"></script></body></html>`;
  }
}
