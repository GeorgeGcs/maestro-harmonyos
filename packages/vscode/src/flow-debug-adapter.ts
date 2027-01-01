import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { documentFileKey, pathKey } from './file-path';
import { DebugPause, DebugSource, FlowDebug, debugWatches } from './flow-debug';
import { object } from './protocol';

const type = 'maestro-harmonyos';
const threadId = 1;
interface Hooks {
  run(file: string, device: string | undefined, debug: FlowDebug, session: vscode.DebugSession): Promise<{ status: string; released: boolean } | undefined>;
  stop(debug: FlowDebug): Promise<void>;
  change(): void;
}
interface Request { seq: number; command: string; arguments?: Record<string, unknown> }
interface LineBreak { id: number; line: number; unsupported: boolean }

function result(b: LineBreak, source?: DebugSource) {
  const verified = !b.unsupported && source?.lines.has(b.line) === true;
  const message = b.unsupported ? '仅支持普通行断点。' : source ? '请在 YAML 命令起始行设置断点。' : '等待 CLI 加载该 Flow。';
  return { id: b.id, line: b.line, verified, message: verified ? undefined : message };
}

class FlowAdapter implements vscode.DebugAdapter {
  private readonly messages = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
  readonly onDidSendMessage = this.messages.event;
  private readonly breaks = new Map<string, LineBreak[]>();
  private lastId = 0;
  private sequence = 0;
  private debug?: FlowDebug;
  private launch?: { file: string; device?: string; panel: boolean };
  private started = false;
  private ended = false;
  private queue = Promise.resolve();

  constructor(private readonly hooks: Hooks, private readonly session: vscode.DebugSession) {}

  private event(event: string, body: object = {}): void {
    this.messages.fire({ type: 'event', seq: ++this.sequence, event, body });
  }

  private output(output: string, category = 'console'): void {
    this.event('output', { output: output + '\n', category });
  }

  private stopped(pause: DebugPause): void {
    this.hooks.change();
    // A panel-started debug session already shows its own source and stack. Opening
    // a native editor in its column also suspends the visible-only frame stream.
    this.event('stopped', { threadId, reason: pause.reason, allThreadsStopped: true,
      preserveFocusHint: this.launch?.panel || undefined });
  }

  handleMessage(message: Request): void {
    this.queue = this.queue.then(async () => {
      const response = (success: boolean, body?: object, reason?: string) =>
        this.messages.fire({ type: 'response', seq: ++this.sequence, command: message.command,
          request_seq: message.seq, success, body, message: reason });
      try {
        const body = await this.request(message.command, message.arguments ?? {});
        response(true, body);
        if (message.command === 'launch') this.event('initialized');
        if (message.command === 'configurationDone' && !this.started && !this.ended) void this.start();
      } catch (error) {
        response(false, undefined, error instanceof Error ? error.message : '调试请求失败。');
      }
    });
  }

  private async start(): Promise<void> {
    this.started = true;
    const { file, device } = this.launch!;
    try {
      const run = await this.hooks.run(file, device, this.debug!, this.session);
      if (run) this.output(`Flow ${run.status}，${run.released ? '设备已释放' : '未确认设备释放，请查看回放面板'}。`);
      this.event('exited', { exitCode: run?.status === '通过' && run.released ? 0 : 1 });
    } catch (error) {
      this.output(error instanceof Error ? error.message : '无法运行选中的 Flow。', 'stderr');
      this.event('exited', { exitCode: 1 });
    } finally {
      this.ended = true;
      this.debug?.dispose();
      this.event('terminated');
    }
  }

  private async request(command: string, args: Record<string, unknown>): Promise<object> {
    if (command === 'initialize') return {
      supportsConfigurationDoneRequest: true, supportsTerminateRequest: true,
      supportsConditionalBreakpoints: false, supportsEvaluateForHovers: false, supportsSetVariable: false,
    };
    if (command === 'disconnect' || command === 'terminate') {
      if (!this.ended && this.debug) {
        this.debug.stop();
        await this.hooks.stop(this.debug);
      }
      if (!this.started) this.ended = true;
      return {};
    }
    if (command === 'launch') {
      if (this.debug || this.ended || args.noDebug || !vscode.workspace.isTrusted) throw new Error('请在可信工作区中启动新的调试会话。');
      const file = args.flow;
      if (typeof file !== 'string' || !path.isAbsolute(file) || !/\.ya?ml$/i.test(file) || !(await fs.stat(file)).isFile()) {
        throw new Error('请选择一个本地 YAML 文件作为调试入口。');
      }
      if (args.deviceId !== undefined && (typeof args.deviceId !== 'string' || !args.deviceId.trim())) throw new Error('请指定有效的 deviceId。');
      const variables = debugWatches(vscode.workspace.getConfiguration('harmonyosRecorder').inspect('debugVariables')?.globalValue ?? []);
      this.launch = { file, device: args.deviceId as string | undefined, panel: args.fromPanel === true };
      this.debug = new FlowDebug({
        source: source => {
          for (const bp of this.breaks.get(source.key) ?? []) {
            this.event('breakpoint', { reason: 'changed', breakpoint: result(bp, source) });
          }
        },
        stopped: pause => this.stopped(pause),
        failed: message => this.output(message, 'stderr'),
        dirty: file => vscode.workspace.textDocuments.some(doc =>
          doc.isDirty && doc.uri.scheme === 'file' && pathKey(doc.uri.fsPath) === pathKey(file)),
      }, variables, args.stopOnEntry !== false);
      return {};
    }
    const debug = this.debug;
    if (!debug) throw new Error('请先启动 Flow 调试。');
    const pause = debug.paused;
    if (args.workbenchSeq !== undefined && args.workbenchSeq !== pause?.seq) throw new Error('暂停位置已变化。');
    switch (command) {
      case 'configurationDone': case 'setExceptionBreakpoints': return {};
      case 'threads': return { threads: [{ id: threadId, name: 'HarmonyOS Flow' }] };
      case 'setBreakpoints': {
        if (!object(args.source) || typeof args.source.path !== 'string') return { breakpoints: [] };
        const key = await documentFileKey(args.source.path);
        const breaks: LineBreak[] = (Array.isArray(args.breakpoints) ? args.breakpoints : []).map(bp => ({
          id: ++this.lastId, line: bp.line, unsupported: !Number.isSafeInteger(bp.line) || bp.line < 1 ||
            !!(bp.condition || bp.logMessage || bp.hitCondition || bp.column),
        }));
        this.breaks.set(key, breaks);
        const source = debug.setBreakpoints(key, breaks.filter(b => !b.unsupported).map(b => b.line));
        return { breakpoints: breaks.map(bp => result(bp, source)) };
      }
      case 'pause':
        debug.requestPause();
        this.output('已请求暂停，当前命令结束后在下一条命令前停住。');
        return {};
      case 'next': case 'stepIn': case 'stepOut': case 'continue':
        await debug.resume(command);
        this.hooks.change();
        this.event('continued', { threadId, allThreadsContinued: true });
        return { allThreadsContinued: true };
      case 'stackTrace': {
        const stackFrames = (pause?.frames ?? []).map((frame, index) => ({
          id: index + 1, name: frame.command.replace(/Command$/, ''),
          source: { path: frame.source.file, name: path.basename(frame.source.file) },
          line: frame.line, column: 1,
        }));
        return { stackFrames, totalFrames: stackFrames.length };
      }
      case 'scopes': return { scopes: pause && args.frameId === 1 ? [
        { name: '当前步骤', variablesReference: pause.seq * 2, expensive: false },
        { name: 'Flow 变量（只读）', variablesReference: pause.seq * 2 + 1, expensive: false },
      ] : [] };
      case 'variables': {
        if (!pause) return { variables: [] };
        const binding = (name: string, value: string) => ({ name, value, variablesReference: 0, presentationHint: { attributes: ['readOnly'] } });
        const vars = Object.entries(pause.variables);
        const variables = args.variablesReference === pause.seq * 2 ?
          [binding('命令', pause.frames[0].command), binding('执行序号', String(pause.seq)), binding('调用深度', String(pause.frames.length))] :
          args.variablesReference !== pause.seq * 2 + 1 ? [] : vars.length ?
            vars.map(([name, value]) => binding(name, value ?? '未定义或非标量')) :
            [binding('查看变量', '在用户设置中添加 harmonyosRecorder.debugVariables 后重新调试')];
        return { variables };
      }
      default: throw new Error('仅支持行断点、单步、暂停、继续和只读变量查看。');
    }
  }

  dispose(): void {
    if (!this.ended && this.debug) {
      this.debug.stop();
      void this.hooks.stop(this.debug).catch(() => undefined);
    }
    this.messages.dispose();
  }
}

export function registerFlowDebugger(context: vscode.ExtensionContext, hooks: Hooks): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('harmonyosRecorder.debugFlow', async (uri?: vscode.Uri, fromPanel = false, stepTrace = false) => {
      const file = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (file?.scheme !== 'file' || !/\.ya?ml$/i.test(file.fsPath)) {
        await vscode.window.showErrorMessage('请先打开一个本地 YAML 文件。');
        return;
      }
      return vscode.debug.startDebugging(vscode.workspace.getWorkspaceFolder(file),
        { type, name: '调试 HarmonyOS Flow', request: 'launch', flow: file.fsPath, stopOnEntry: true, fromPanel: fromPanel === true, stepTrace: stepTrace === true });
    }),
    vscode.debug.registerDebugConfigurationProvider(type, {
      resolveDebugConfiguration(_folder, config) {
        if (!config.type && !config.request && vscode.window.activeTextEditor?.document.languageId === 'yaml') {
          return { type, name: '调试 HarmonyOS Flow', request: 'launch', flow: '${file}' };
        }
        return config;
      },
    }),
    vscode.debug.registerDebugAdapterDescriptorFactory(type, {
      createDebugAdapterDescriptor: session => new vscode.DebugAdapterInlineImplementation(new FlowAdapter(hooks, session)),
    }),
  );
}
