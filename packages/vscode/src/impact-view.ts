import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { impactQuery, ImpactQuery, ImpactReport, impactSummary, impactWatcher, recommendedFor, revisionError } from './flow-impact';
import { inspectImpact, ToolSettings } from './launcher';
import { documentFileKey, pathKey } from './file-path';

type Item = vscode.TreeItem & { children?: Item[] };
type Selection = { folder: vscode.WorkspaceFolder; query: ImpactQuery };
export type LoadedSuites = Selection & { report: ImpactReport; stale: boolean };

const messages: Record<string, string> = {
  CONFIG_CHANGED: '配置已改动，请完整复测', CHANGED_PATH_UNAVAILABLE: '路径已删除或移动，无法还原旧引用',
  DYNAMIC_REFERENCE: '路径在运行时确定', LIMIT_EXCEEDED: '扫描超限，请缩小范围',
  UNTRACKED_INPUT: '无法静态确定该文件的使用范围', PATH_OUTSIDE_SCOPE: '引用超出工作区',
  FLOW_SYNTAX: 'Flow 语法错误', FLOW_CYCLE: '存在循环引用', MISSING_FLOW: '找不到子 Flow',
  MISSING_MEDIA: '找不到媒体', MISSING_SCRIPT: '找不到脚本', MISSING_SCREENSHOT: '找不到基准图',
  CHECK_ERROR: '读取或解析失败',
};

function item(label: string, icon: string, description?: string, children?: Item[]): Item {
  const row: Item = new vscode.TreeItem(label, children?.length ? vscode.TreeItemCollapsibleState.Collapsed :
    vscode.TreeItemCollapsibleState.None);
  row.description = description;
  row.iconPath = new vscode.ThemeIcon(icon);
  row.children = children;
  return row;
}

function inside(folder: vscode.WorkspaceFolder, uri: vscode.Uri) {
  return uri.scheme === 'file' && vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() === folder.uri.toString();
}

function uniqueInputs(state: LoadedSuites) {
  return new Set([...state.report.changed, ...state.report.suites.flatMap(s =>
    [...s.inputs, ...s.reasons.map(r => r.file)])].map(f => pathKey(path.join(state.folder.uri.fsPath, f))));
}

export class ImpactView implements vscode.TreeDataProvider<Item>, vscode.Disposable {
  private readonly refresh = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.refresh.event;
  private readonly updates = new vscode.EventEmitter<LoadedSuites>();
  readonly onUpdate = this.updates.event;
  private readonly tree = vscode.window.createTreeView('harmonyosRecorder.impact', { treeDataProvider: this });
  private watcher?: vscode.Disposable;
  private active?: AbortController;
  private selection?: Selection;
  private current?: LoadedSuites;
  private rows: Item[] = [];

  constructor(private readonly tools: (uri: vscode.Uri) => ToolSettings,
    private readonly check: (uris: vscode.Uri[]) => Promise<void>) {}

  dispose() {
    this.active?.abort();
    this.watcher?.dispose();
    this.refresh.dispose();
    this.updates.dispose();
    this.tree.dispose();
  }

  getChildren(node?: Item) { return node ? node.children ?? [] : this.rows; }
  getTreeItem(node: Item) { return node; }

  private async choose(uri?: vscode.Uri, directories = false) {
    return vscode.window.showOpenDialog({
      defaultUri: uri, title: directories ? '选择套件目录，可多选' : '选择已修改的 Flow、脚本或测试资源',
      canSelectFiles: !directories, canSelectFolders: directories, canSelectMany: true,
    });
  }

  async show(files?: readonly vscode.Uri[], listSuites = false) {
    if (!vscode.workspace.isTrusted) throw new Error('请先信任当前工作区。');
    const targets = files?.length ? files : await this.choose(undefined, listSuites);
    if (!targets?.length) return;
    const folder = vscode.workspace.getWorkspaceFolder(targets[0]);
    if (!folder || targets.some(file => !inside(folder, file))) throw new Error('请在同一个本地工作区中选择文件。');
    const root = folder.uri.fsPath;
    const configured = vscode.workspace.getConfiguration('harmonyosRecorder', folder.uri).get<string[]>('flowSuites', []);
    const previous = this.selection?.folder.uri.toString() === folder.uri.toString() ? this.selection.query.suites : [];
    const suites = listSuites ? targets.map(t => t.fsPath) : previous.length ? previous : configured.length ? configured :
      (await this.choose(folder.uri, true))?.map(t => t.fsPath);
    if (!suites?.length) return;
    const query = impactQuery(root, suites, listSuites ? [] : targets.map(t => t.fsPath));
    if (query.suites.some(s => !inside(folder, vscode.Uri.file(path.resolve(root, s))))) throw new Error('套件目录必须在同一个工作区内。');
    return this.load({ folder, query });
  }

  async fromGit(files?: readonly vscode.Uri[], ref?: string) {
    if (!vscode.workspace.isTrusted) throw new Error('请先信任当前工作区。');
    const folders = vscode.workspace.workspaceFolders?.filter(f => f.uri.scheme === 'file') ?? [];
    const folder = files?.length ? vscode.workspace.getWorkspaceFolder(files[0]) :
      this.selection?.folder ?? (folders.length === 1 ? folders[0] :
        await vscode.window.showWorkspaceFolderPick({ placeHolder: '选择要分析的本地工作区' }));
    if (!folder) return;
    if (folder.uri.scheme !== 'file' || files?.some(f => !inside(folder, f))) throw new Error('请选择同一工作区下的本地套件。');
    const configured = vscode.workspace.getConfiguration('harmonyosRecorder', folder.uri).get<string[]>('flowSuites', []);
    const prior = this.selection?.folder.uri.toString() === folder.uri.toString() ? this.selection.query : undefined;
    const suites = files?.length ? files.map(f => f.fsPath) : prior?.suites.length ? prior.suites :
      configured.length ? configured : (await this.choose(folder.uri, true))?.map(t => t.fsPath);
    if (!suites?.length) return;
    const since = ref ?? await vscode.window.showInputBox({
      title: '根据 Git 改动选择复测入口', prompt: 'HEAD 检查本地改动，origin/main 还包含分支提交。只读取本地历史。',
      value: prior?.since ?? 'HEAD', validateInput: revisionError,
    });
    if (since === undefined) return;
    const root = folder.uri.fsPath;
    const query = impactQuery(root, suites, [], since);
    if (query.suites.some(s => !inside(folder, vscode.Uri.file(path.resolve(root, s))))) throw new Error('请在同一工作区内选择套件。');
    return this.load({ folder, query });
  }

  async reload() { if (this.selection) return this.load(this.selection); return this.show(undefined, true); }

  private invalidate(state: LoadedSuites) {
    if (state.stale || state !== this.current) return;
    state.stale = true;
    this.rows = [];
    this.tree.message = '本次清单已过期。请保存修改并刷新。';
    this.refresh.fire();
    this.updates.fire(state);
  }

  private async load(selection: Selection, retryQueuedEvents = true): Promise<ImpactReport | undefined> {
    const { folder, query } = selection;
    const root = folder.uri.fsPath;
    this.active?.abort();
    this.watcher?.dispose();
    if (this.current) this.invalidate(this.current);
    this.selection = selection;
    const job = this.active = new AbortController();
    const changed = new Set<string>();
    const edited = new Set<string>();
    // Watch workspace changes before starting the JVM. A late reply must not revive an old plan.
    const events = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
    let relevant: ((file: string) => boolean) | undefined;
    let state: LoadedSuites | undefined;
    const observe = (uri: vscode.Uri) => {
      if (!inside(folder, uri)) return;
      const file = pathKey(uri.fsPath);
      if (state && relevant) {
        if (relevant(file)) this.invalidate(state);
      } else if (changed.size <= 4096) changed.add(file);
    };
    const noteEdit = (uri: vscode.Uri) => {
      if (!state && inside(folder, uri)) edited.add(pathKey(uri.fsPath));
      observe(uri);
    };
    this.watcher = vscode.Disposable.from(events, events.onDidChange(observe), events.onDidCreate(observe),
      events.onDidDelete(observe), vscode.workspace.onDidChangeTextDocument(e => { if (e.contentChanges.length) noteEdit(e.document.uri); }),
      vscode.workspace.onDidSaveTextDocument(doc => noteEdit(doc.uri)),
      vscode.workspace.onDidRenameFiles(e => e.files.forEach(f => { noteEdit(f.oldUri); noteEdit(f.newUri); })),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('harmonyosRecorder', folder.uri)) {
          if (state) this.invalidate(state); else job.abort();
          if (e.affectsConfiguration('harmonyosRecorder.flowSuites', folder.uri)) this.selection = undefined;
        }
      }));
    try {
      const report = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: '正在读取 Flow 引用关系', cancellable: true,
      }, async (_, token) => {
        const cancel = token.onCancellationRequested(() => job.abort());
        try { return await inspectImpact(root, this.tools(folder.uri), query, job.signal); }
        finally { cancel.dispose(); }
      });
      if (job.signal.aborted) return;
      const next = { folder, query, report, stale: false };
      const inputs = uniqueInputs(next);
      relevant = impactWatcher(root, report, inputs);
      const dirty = vscode.workspace.textDocuments.filter(doc => doc.isDirty && doc.uri.scheme === 'file');
      if (query.since && dirty.some(doc => inside(folder, doc.uri))) {
        throw new Error('Git 只能读取已保存的文件。请保存工作区中的修改后再刷新。');
      }
      if (dirty.length) {
        const ids = new Set(await Promise.all(dirty.map(doc => documentFileKey(doc.uri.fsPath))));
        for (const name of inputs) {
          job.signal.throwIfAborted();
          if (ids.has(await documentFileKey(name))) throw new Error('请先保存影响分析涉及的文件，再刷新。');
        }
      }
      if (job.signal.aborted) return;
      if (changed.size > 4096 || [...changed].some(relevant)) {
        // A newly created suite may deliver queued OS notifications after scan startup.
        // Discard this result and re-read once. Editor changes always require an explicit refresh.
        if (retryQueuedEvents && ![...edited].some(relevant)) return this.load(selection, false);
        throw new Error('分析期间文件发生变化，请保存后重新分析。');
      }
      state = this.current = next;
      this.render(next);
      this.refresh.fire();
      this.updates.fire(next);
      await vscode.commands.executeCommand('setContext', 'harmonyosRecorder.hasImpact', true);
      if (!job.signal.aborted) await vscode.commands.executeCommand('harmonyosRecorder.impact.focus');
      return report;
    } catch (error) {
      if (!job.signal.aborted) throw error;
    } finally {
      if (this.active === job) {
        this.active = undefined;
        if (!state) this.watcher?.dispose();
      }
    }
  }

  private render(state: LoadedSuites) {
    const { report } = state;
    const overview = impactSummary(report);
    const git = report.git ? ' · Git ' + state.query.since + ' (' + report.git.base.slice(0, 8) +
      ') · 改动 ' + report.changed.length + ' 个文件' : '';
    this.tree.message = overview.label + git + ' · ' + report.suites.length + ' 个套件 · 离线';
    const link = (row: Item, file: string, line?: number | null) => {
      row.command = { command: 'harmonyosRecorder.openReference', title: '打开引用行', arguments: [file, line ?? 1] };
      return row;
    };
    this.rows = report.suites.map(s => {
      const entries = recommendedFor(report, s);
      const problems = s.reasons.map(r => link(item(messages[r.code] ?? r.code, 'warning', r.file), r.file, r.line));
      if (entries.length && report.changed.length && !s.reasons.length && (s.config || s.entries.some(e => e.ordered))) {
        problems.push(item('保留整套执行', 'info', '避免拆开配置或有顺序依赖的用例'));
      }
      const children = entries.map(e => {
        const hints = [e.direct && '文件本身改动', e.recording && '含录屏', e.ordered && '按序运行',
          e.paths.length && e.paths.length + (e.truncated ? '+' : '') + ' 条引用路径'].filter(Boolean);
        const paths = e.paths.map((chain, i) => {
          const steps = chain.map(c => link(item(c.from + (c.line ? ':' + c.line : ''), 'go-to-file',
            (c.conditional ? '可能调用 ' : '引用 ') + c.to), c.from, c.line));
          return item('引用 ' + (i + 1), 'references', chain.map(c => path.basename(c.to)).join(' → '), steps);
        });
        return link(item(path.basename(e.file), 'file-code', [path.dirname(e.file), ...hints].join(' · '), paths), e.file);
      });
      const parent = item(s.suite, 'folder', entries.length + ' / ' + s.entries.length, [...problems, ...children]);
      if (parent.children?.length) parent.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
      return parent;
    });
  }

  private ready() {
    if (!this.current || this.current.stale) throw new Error('请先刷新受影响的 Flow。');
    return this.current;
  }

  async openFile(file: string, line: number) {
    if (typeof file !== 'string') return;
    const state = this.ready();
    const root = state.folder.uri.fsPath;
    if (!uniqueInputs(state).has(pathKey(path.join(root, file))) || !Number.isSafeInteger(line) || line < 1) return;
    const full = path.join(root, file);
    const real = await fs.realpath(full);
    const rel = path.relative(await fs.realpath(root), real);
    if (!rel || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) || !(await fs.stat(real)).isFile()) return;
    if (this.ready() !== state) return;
    const uri = vscode.Uri.file(full);
    if (!/\.(ya?ml|js)$/i.test(file)) return vscode.commands.executeCommand('vscode.open', uri);
    const pos = new vscode.Position(line - 1, 0);
    await vscode.window.showTextDocument(uri, { selection: new vscode.Range(pos, pos) });
  }

  async verify(state: LoadedSuites, signal?: AbortSignal) {
    if (this.ready() !== state) throw new Error('套件选择已变更，请重新确认。');
    if (state.query.since && vscode.workspace.textDocuments.some(doc => doc.isDirty && inside(state.folder, doc.uri))) {
      this.invalidate(state);
      throw new Error('Git 分析后有文件尚未保存，请保存并刷新。');
    }
    const latest = await inspectImpact(state.folder.uri.fsPath, this.tools(state.folder.uri), state.query, signal);
    if (JSON.stringify(latest) !== JSON.stringify(state.report) || this.ready() !== state) {
      this.invalidate(state);
      throw new Error('入口、配置或依赖关系已变更，请刷新套件。');
    }
  }

  async checkAffected() {
    const state = this.ready();
    if (state.query.since) await this.verify(state);
    const overview = impactSummary(state.report);
    if (overview.blocked) throw new Error('请先处理套件诊断，再重新分析。');
    if (!overview.selected.length) { void vscode.window.showInformationMessage(overview.label); return; }
    const files = new Set(overview.selected.map(e => e.file));
    await this.check([...files].map(f => vscode.Uri.joinPath(state.folder.uri, f)));
  }

  async exportReport() {
    const state = this.ready();
    if (state.query.since) await this.verify(state);
    const destination = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.joinPath(state.folder.uri, 'flow-impact.json'),
      filters: { JSON: ['json'] }, title: '导出套件和引用路径，另存为新文件' });
    if (!destination || this.ready() !== state) return;
    if (destination.scheme !== 'file' || !destination.fsPath.endsWith('.json')) throw new Error('请另存为本地 JSON 文件。');
    await fs.writeFile(destination.fsPath, JSON.stringify(state.report, null, 2) + '\n', { flag: 'wx' });
    void vscode.window.showInformationMessage('已导出影响分析清单。');
    return destination.fsPath;
  }
}
