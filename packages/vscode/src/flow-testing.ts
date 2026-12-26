import * as vscode from 'vscode';
import * as path from 'node:path';
import { ImpactView, LoadedSuites } from './impact-view';
import { ImpactSuite, recommendedFor, recommendedRun } from './flow-impact';
import { changedInputs, failureSelection, historyAttempt, historyNames, reviewRun, Review, selectEntries, SuiteSelection } from './run-review';
import type { InteractiveRun } from './interactive-run';
import { boundedRead, replayEvidence, ReplayEvidenceLink, replayFileHash } from './replay-evidence';

export interface PlannedRun {
  state: LoadedSuites;
  selection: SuiteSelection;
  deviceId?: string;
  previous?: Review;
  token?: vscode.CancellationToken;
  confirmedRecommendation?: boolean;
}
type SuiteItems = { suite: ImpactSuite; group: vscode.TestItem; children: Map<string, vscode.TestItem> };

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export class FlowTesting implements vscode.Disposable {
  private readonly controller = vscode.tests.createTestController('maestroHarmonyOS', 'Maestro HarmonyOS');
  private readonly listen: vscode.Disposable;
  private current?: LoadedSuites;
  private suites: SuiteItems[] = [];
  private running = false;

  constructor(view: ImpactView, private readonly execute: (request: PlannedRun) => Promise<InteractiveRun | undefined>,
    private readonly openEvidence: (link: ReplayEvidenceLink) => Promise<void>) {
    this.listen = view.onUpdate(state => this.load(state));
    this.controller.refreshHandler = async () => { await view.reload(); };
    this.controller.createRunProfile('在鸿蒙设备上运行', vscode.TestRunProfileKind.Run,
      (request, token) => this.run(request, token), true);
  }

  counts() {
    let entries = 0;
    this.controller.items.forEach(group => { entries += group.children.size; });
    return { suites: this.controller.items.size, entries };
  }

  dispose() { this.listen.dispose(); this.controller.dispose(); }

  private load(state: LoadedSuites) {
    this.current = state;
    const { folder, report } = state;
    this.suites = state.stale ? [] : report.suites.map(suite => {
      const id = JSON.stringify([folder.uri.toString(), suite.suite]);
      const group = this.controller.createTestItem(id, suite.suite, vscode.Uri.joinPath(folder.uri, suite.suite));
      const children = new Map<string, vscode.TestItem>();
      const selected = new Set(recommendedFor(report, suite));
      if (suite.status === 'blocked' || suite.status === 'error') group.error = '请先解决套件诊断并刷新。';
      for (const entry of suite.entries) {
        const uri = vscode.Uri.joinPath(folder.uri, entry.file);
        const child = this.controller.createTestItem(entry.file, path.posix.relative(suite.suite, entry.file), uri);
        child.description = [report.changed.length && selected.has(entry) && '建议复测', entry.ordered && '按序执行',
          entry.recording && '含录屏'].filter(Boolean).join(' · ');
        children.set(entry.file, child);
        group.children.add(child);
      }
      return { group, suite, children };
    });
    this.controller.items.replace(this.suites.map(s => s.group));
  }

  async runRecommended() {
    const state = this.current;
    if (!state || state.stale || this.running || !vscode.workspace.isTrusted) {
      throw new Error('请等待当前执行结束，保存修改并刷新影响分析。');
    }
    const proposal = recommendedRun(state.report);
    if (!proposal.selected.length) { void vscode.window.showInformationMessage(proposal.label); return; }
    const items = this.suites.flatMap(s => recommendedFor(state.report, s.suite).map(e => s.children.get(e.file)!));
    const action = '确认复测';
    const choice = await vscode.window.showWarningMessage(proposal.label, {
      modal: true, detail: proposal.details,
    }, action);
    if (choice !== action) return;
    if (state.stale || state !== this.current) throw new Error('复测清单已变更，请重新分析。');
    await this.run(new vscode.TestRunRequest(items), undefined, true);
  }

  private async run(request: vscode.TestRunRequest, controllerToken?: vscode.CancellationToken, confirmedRecommendation = false) {
    const state = this.current;
    if (!state || state.stale || this.running || !vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('请等待当前执行结束，保存并重新载入测试套件。');
      return;
    }
    const job = this.controller.createTestRun(request);
    const token = controllerToken ?? job.token;
    this.running = true;
    const pending = new Set<vscode.TestItem>();
    try {
      const wanted = (test: vscode.TestItem, group: vscode.TestItem) =>
        (!request.include || request.include.includes(group) || request.include.includes(test)) &&
        !request.exclude?.includes(group) && !request.exclude?.includes(test);
      const plans = [];
      for (const s of this.suites) {
        const pairs = [...s.children].filter(([, t]) => wanted(t, s.group));
        if (!pairs.length) continue;
        plans.push({ pairs, selection: selectEntries(s.suite, pairs.map(([f]) => f)) });
      }
      for (const plan of plans) for (const [, test] of plan.pairs) { pending.add(test); job.enqueued(test); }
      let deviceId: string | undefined;
      for (const { pairs, selection } of plans) {
        if (token.isCancellationRequested || state.stale || state !== this.current) break;
        for (const [, test] of pairs) job.started(test);
        const run = await this.execute({ state, selection, token, deviceId, confirmedRecommendation });
        if (!run) break;
        deviceId = run.request.connection.deviceId;
        const review = run.attempt && await reviewRun(state.folder.uri.fsPath, run.attempt).catch(() => undefined);
        const consistent = review && review.deviceId === deviceId && review.released && run.releaseConfirmed &&
          ((review.status === 'passed' && run.status === '通过') || (review.status === 'failed' && run.status === '失败'));
        if (run.attempt) job.appendOutput('本次运行产物 ' + run.attempt.artifactsDir + '\r\n');
        for (const [file, test] of pairs) {
          const found = review?.flows.find(f => f.file === file);
          if (run.status === '已停止' && run.releaseConfirmed && review?.status === 'cancelled' && review.released) {
            if (found?.passed) job.passed(test); else job.skipped(test);
          }
          else if (!consistent || !found || found.passed === null || (found.passed && review?.status === 'failed' && !review.flows.some(f => !f.passed))) {
            const reason = run.notStarted ? '未启动' : !run.releaseConfirmed ? '尚未核实设备释放' : '未能核实入口结果';
            job.errored(test, new vscode.TestMessage([reason, run.failureReason].filter(Boolean).join('。')));
          } else if (found.passed) job.passed(test);
          else {
            const failure = new vscode.TestMessage(run.failureReason || 'Flow 执行失败');
            if (found.step && run.attempt) {
              const details = await replayEvidence(run.attempt, found.step);
              const source = details.links.find(l => l.offset !== undefined && l.sha256);
              if (source) {
                const bytes = await boundedRead(source.file, 4 * 1024 * 1024);
                if (replayFileHash(bytes) === source.sha256) {
                  const line = bytes.toString('utf8').slice(0, source.offset).split(/\r\n?|\n/).length - 1;
                  failure.location = new vscode.Location(vscode.Uri.file(source.file), new vscode.Position(line, 0));
                }
              }
            }
            job.failed(test, failure);
          }
          pending.delete(test);
        }
        if (!consistent || run.status !== '通过') break;
      }
    } catch (error) {
      if (!token.isCancellationRequested) {
        for (const test of pending) job.errored(test, new vscode.TestMessage(message(error)));
        pending.clear();
        void vscode.window.showErrorMessage(message(error));
      }
    } finally {
      for (const test of pending) job.skipped(test);
      this.running = false;
      job.end();
    }
  }

  async history() {
    const folders = vscode.workspace.workspaceFolders?.filter(f => f.uri.scheme === 'file') ?? [];
    const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: '选择原回放工作区' });
    if (!folder) return;
    const root = folder.uri.fsPath;
    const names = await historyNames(root);
    if (!names.length) { void vscode.window.showInformationMessage('当前工作区还没有回放记录。'); return; }
    const picked = await vscode.window.showQuickPick(names, { title: '选择历史任务 · 最近 100 次，按 UTC 时间倒序' });
    if (!picked) return;
    const review = await reviewRun(root, await historyAttempt(root, picked));
    const failed = review.status === 'failed' ? review.flows.filter(f => f.passed === false) : [];
    const status = review.reason ?? '设备已释放';
    const chosen = await vscode.window.showQuickPick([
      ...failed.map(f => ({ label: f.file, description: '失败', flow: f })),
      { label: '打开运行产物目录', description: review.status, flow: undefined },
    ], { title: '失败入口 ' + failed.length + ' · ' + status,
      placeHolder: review.previous ? '复测自 ' + review.previous : '查看失败行、截图及日志' });
    if (!chosen) return;
    const flow = chosen.flow;
    if (!flow) return void await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(review.attempt.artifactsDir));
    const evidence = await replayEvidence(review.attempt, flow.step);
    const actions = evidence.links.map(link => ({ label: link.label, link: link as ReplayEvidenceLink | undefined }));
    if (!review.reason) actions.unshift({ label: '核对当前版本并复测此入口…', link: undefined });
    const action = await vscode.window.showQuickPick(actions, { title: flow.file, placeHolder: evidence.reason ?? status });
    if (!action) return;
    if (action.link) return this.openEvidence(action.link);
    const state = this.current;
    if (!state || state.stale || state.folder.uri.toString() !== folder.uri.toString()) {
      throw new Error('请先载入或刷新原工作区的套件。复测只使用当前工作区已确认的入口。');
    }
    const selection = failureSelection(root, state.report.suites, review, flow.file);
    const changed = await changedInputs(root, selection, review);
    if (state.stale || state !== this.current) throw new Error('清单已过期，请刷新后重试。');
    const difference = changed.length ? '已变化或无法比对的输入 ' + changed.slice(0, 6).join('、') + (changed.length > 6 ? '…' : '') :
      '当前套件已登记的源码与原快照一致。';
    const yes = '用当前文件复测';
    const choice = await vscode.window.showWarningMessage('确认可以从入口独立执行 ' + flow.file + '？', {
      modal: true, detail: difference + '\n使用原设备和当前工作区配置。请先确认应用状态和测试数据，原报告会保留。',
    }, yes);
    if (choice === yes) await this.execute({ state, selection, previous: review, deviceId: review.deviceId });
  }
}
