import * as path from 'node:path';
import { failureDebugPlan } from './failure-debug';
import type { DebugFrame, Advance } from './flow-debug';
import type { InteractiveRun } from './interactive-run';
import { LiveStep, sourceSnapshot, type RunProgress } from './live-trace';
import type { Snapshot, Transport } from './protocol';
import { preferredChoice, previewSelectors, readSelectorPreview, selectionNote } from './selector-preview';
import { boundedRead, logTail, replayEvidence, replayFileHash, ReplayFailure, stepImages } from './replay-evidence';
import { errorMessage, RecorderSession } from './session';
import { webHint } from './web-context';

export async function selectorChoices(transport: Transport, snapshot: Snapshot, nodeId: unknown) {
  const node = snapshot.nodes.find(item => item.nodeId === nodeId);
  if (!node) return;
  const candidates = snapshot.selectorPreviewVersion === 1
    ? readSelectorPreview(await transport.request('previewSelector', { snapshotId: snapshot.snapshotId, nodeId }), snapshot, node)
    : previewSelectors(snapshot.nodes, node);
  return { type: 'selectorPreview', snapshotId: snapshot.snapshotId, nodeId, candidates,
    preferred: preferredChoice(node, candidates)?.source, note: selectionNote(node, candidates) };
}

// Internal configuration events have execution numbers but no user-editable source.
// The report and the evidence heading must count exactly the same rows.
export function reportSteps(steps: LiveStep[]) {
  return steps.filter(step => step.source || step.state === '失败').reverse();
}

// Send display values only. CLI debug tokens, raw tool paths and device operation handles stay on the host.
export function displayProgress({ steps, current, flows, limited }: RunProgress) {
  const displayStep = ({ source, ...rest }: LiveStep) => ({
    ...rest, source: source ? path.basename(source.identity).slice(0,256) : undefined,
  });
  return {
    flows: flows.map(f => ({ name: path.basename(f.name), state: f.state, subflows: f.subflows.map(displayStep) })),
    current: current && displayStep(current), steps: reportSteps(steps).map(displayStep), recent: limited ?? steps.length >= 200,
  };
}
export function workbenchRun(run: InteractiveRun, visible: boolean) {
  const pause = run.debug?.paused;
  return {
    id: run.viewId, name: path.basename(run.request.input.flowPath || 'recorded-flow.yaml'),
    device: run.request.connection.deviceId, status: pause ? '已暂停' : run.status, active: run.active, canStop: run.active,
    canPreview: run.active && run.status !== '正在停止', preview: run.previewEnabled,
    debug: !!run.debug, stepTrace: run.request.input.stepTrace === true, release: run.releaseConfirmed, notStarted: run.notStarted,
    failure: run.failure, failureReason: run.failureReason, artifacts: !!run.attempt,
    progress: displayProgress(run.progress),
    pause: pause && {
      seq: pause.seq, reason: pause.reason, variables: pause.variables,
      frames: pause.frames.map(({ source, command, line }) => ({ file: path.basename(source.file), line, command })),
    },
    frame: visible && run.previewEnabled ? run.frame : undefined, frameTime: run.frameUpdatedAt,
  };
}

/** Keep both hosts on the same wire format. No local paths or raw recording history are sent. */
export function workbenchState(session: RecorderSession, run: InteractiveRun | undefined, options: {
  visible: boolean; busy: boolean; project?: string; includeYaml: boolean; webCheck?: unknown;
  checkingWeb?: boolean; exporting?: boolean; preparing?: string;
}) {
  const { replayFailure, steps, artifactsDir, ...state } = session.state;
  return {
    type: 'state', ...state, hasReplayFailure: !!replayFailure, artifactsDir: !!artifactsDir,
    web: webHint(state.snapshot?.webContext, state.snapshot?.snapshotId, options.webCheck),
    checkingWeb: !!options.checkingWeb, busy: options.busy, preparing: options.preparing, stepCount: steps.length,
    yaml: options.includeYaml ? session.yaml() : undefined,
    canExportEvidence: !!run?.attempt && !run.active, exportingEvidence: !!options.exporting,
    project: options.project, device: state.connected ? session.replayConnection?.deviceId : undefined,
    run: run && workbenchRun(run, options.visible),
  };
}

export type PanelCommand = Advance | 'pause';
export function panelCommand(run: InteractiveRun | undefined, id: unknown, seq: unknown, action: unknown): PanelCommand {
  if (!run?.active || !run.debug || id !== run.viewId || run.status === '正在停止') throw new Error('当前调试会话已结束。');
  if (action === 'pause' && !run.debug.paused && seq === undefined) return action;
  if ((action === 'next' || action === 'continue' || action === 'stepIn' || action === 'stepOut') &&
      run.debug.paused && run.debug.paused.seq === seq) return action;
  throw new Error('暂停位置已变化，请使用当前步骤的工具栏。');
}

export function activeFrame(run: InteractiveRun | undefined, id: unknown, seq: unknown, index: unknown) {
  const pause = run?.debug?.paused;
  if (!run?.active || run.viewId !== id || !pause || pause.seq !== seq ||
      typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= pause.frames.length) return;
  return pause.frames[index];
}

// Limit excerpts and hide common secret fields even when showing the original source beside redacted watches.
function mask(line: string): string {
  return line.slice(0, 1500).replace(
    /^(\s*(?:-\s+)?["']?[\w.-]*(?:password|passwd|secret|token|api[_-]?key|credential|authorization|private[_-]?key)[\w.-]*["']?\s*:).*$/i,
    '$1 ••••••',
  );
}
export function codeWindow(bytes: Buffer, hash: string, position: { line: number } | { offset: number }, radius = 35) {
  if (replayFileHash(bytes) !== hash) return;
  const source = bytes.toString('utf8');
  if ('offset' in position && (!Number.isSafeInteger(position.offset) || position.offset < 0 || position.offset >= source.length)) return;
  const line = 'line' in position ? position.line : source.slice(0, position.offset).split(/\r\n?|\n/).length;
  const rows = source.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  if (!Number.isSafeInteger(line) || line < 1 || line > rows.length) return;
  const first = Math.max(1, line - radius);
  return { first, line, lines: rows.slice(first - 1, line + radius).map(mask) };
}

type BreakpointReader = (source: DebugFrame['source']) => number[];
export class WorkbenchSource {
  private revision = 0;
  private last = '';
  private shownFrame = 0;
  private pauseKey = '';

  /** Source loading never stalls the CLI. Late reads from a previous pause or attempt are discarded. */
  async update(run: InteractiveRun | undefined, send: (message: object) => void, breakpoints: BreakpointReader,
      frameIndex?: number, force = false) {
    const pause = run?.debug?.paused;
    const pauseKey = run?.viewId + '/' + pause?.seq;
    if (pauseKey !== this.pauseKey) { this.shownFrame = 0; this.pauseKey = pauseKey; }
    if (frameIndex !== undefined && pause?.frames[frameIndex]) this.shownFrame = frameIndex;
    const index = this.shownFrame;
    const frame = pause?.frames[index];
    const live = run?.active && !pause ? run.progress.current : undefined;
    const key = frame ? pauseKey + '/' + index : live && run ? run.viewId + '/' + live.id : '';
    if (!force && this.last === key) return;
    const revision = ++this.revision;
    this.last = key;
    if (!run) return;
    const header = { type: 'workbenchSource', id: run.viewId, seq: pause?.seq, step: live?.id, index };
    if (!key) { send(header); return; }
    const file = frame?.source.file ?? (live?.source && run.attempt &&
      await sourceSnapshot(run.attempt.attemptDir, live.source));
    const bytes = file && await boundedRead(file, 8 * 1024 * 1024).catch(() => undefined);
    if (revision !== this.revision || !run.active || pause !== run.debug?.paused) return;
    const code = bytes ? frame ? codeWindow(bytes, frame.source.hash, frame)
      : live?.source && codeWindow(bytes, live.source.sha256, live.source) : undefined;
    const locations = frame && code
      ? [...frame.source.lines].filter(n => n >= code.first && n < code.first + code.lines.length)
      : [];
    send({ ...header, code, locations, breakpoints: frame ? breakpoints(frame.source) : [],
      file: path.basename(frame?.source.file ?? live?.source?.identity ?? '') });
  }
}

export async function stepDetail(failure: ReplayFailure, run: InteractiveRun | undefined, stepId?: string,
    archive?: { progress: RunProgress; failure?: string }) {
  const target = stepId ?? run?.failure;
  const rows = reportSteps((archive ?? run)?.progress.steps ?? []);
  const index = rows.findIndex(step => step.id === target);
  const selected = rows[index];
  const review = archive ? !!target && target === archive.failure : run?.status === '失败' && !run.active && target === run.failure;
  const { links, reason, ...details } = await replayEvidence(failure, target, stepId === undefined, review);
  const yaml = links.find(link => link.offset !== undefined);
  const log = links.find(link => link.label.startsWith('日志')) ?? links.find(link => link.label === '回放控制台日志');
  const [bytes, previews, logPreview] = await Promise.all([
    yaml ? boundedRead(yaml.file, 4 * 1024 * 1024).catch(() => undefined) : undefined,
    stepImages(links, details.layout),
    log ? logTail(log).catch(error => errorMessage(error)) : undefined,
  ]);
  const code = yaml?.sha256 && yaml.offset !== undefined && bytes
    ? codeWindow(bytes, yaml.sha256, { offset: yaml.offset }, 4) : undefined;
  let failureDebug: { line?: number; entry?: string; reason?: string } | undefined;
  let completedTarget = false;
  if (run?.status === '通过' && run.releaseConfirmed && selected?.state === '通过' && code &&
      run.request.input.flowPath && !run.request.input.hapPreparation && !run.request.input.additionalFlows?.length &&
      !run.request.input.gitSelection && run.request.input.yaml === undefined) {
    // Verify the whole archived route only on confirmation, not on every row click.
    completedTarget = true;
    failureDebug = { line: code.line, entry: path.basename(run.request.input.flowPath) };
  } else if (run?.failure && target === run.failure && run.status === '失败') {
    try {
      const plan = await failureDebugPlan(run, run.viewId, target);
      failureDebug = { line: plan.route.at(-1)!.line, entry: path.basename(plan.entry) };
    } catch (error) { failureDebug = { reason: errorMessage(error) }; }
  }
  return { links, message: { type: 'stepEvidence', id: run?.viewId, stepId: target, failureDebug, completedTarget,
    stepLabel: selected ? `第 ${index + 1} 步${selected.tryNo ? ` · 第 ${selected.tryNo} 次尝试` : ''}` : undefined,
    reason: reason ?? (!stepId || stepId === run?.failure ? run?.failureReason : undefined),
    code, file: selected?.source && path.basename(selected.source.identity),
    log: logPreview, ...details, ...previews, links: links.map(link => link.label) } };
}
