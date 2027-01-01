import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { LiveTrace } from './live-trace';
import { historyAttempt, historyNames, reviewRun } from './run-review';
import { boundedRead, localFile, record, replayFileHash } from './replay-evidence';
import { displayProgress, stepDetail } from './workbench';

// A read-only report has no InteractiveRun and cannot become a rerun request.
const message = '无法核对所选记录，请刷新历史列表并查看原始报告。';
const changed = '记录在打开后发生变化，请重新打开。';
const statuses = { passed: '通过', failed: '失败', cancelled: '已停止', blocked: '未开始', unknown: '结果未确认' };

export class TraceHistory {
  private selected?: Awaited<ReturnType<typeof sealedRun>>;
  private generation = 0;

  get active() { return !!this.selected; }
  presentation() {
    return this.selected ? { run:this.selected.view, canExportEvidence:false } : {};
  }
  clear() { ++this.generation; this.selected = undefined; }

  async list(root: string) {
    return { type:'traceOptions', names:await historyNames(root) };
  }

  async open(root: string, name: unknown, ready: () => boolean) {
    const version = ++this.generation;
    if (typeof name !== 'string' || !(await historyNames(root)).includes(name)) throw new Error(message);
    const next = await sealedRun(root, name);
    if (this.generation !== version || !ready()) return false;
    this.selected = next;
    return true;
  }

  async evidence(runId: unknown, stepId: unknown) {
    const selected = this.selected;
    if (!selected || selected.view.id !== runId || typeof stepId !== 'string' ||
        !selected.view.progress.steps.some(s => s.id === stepId)) return;
    await selected.check();
    const { message: detail } = await stepDetail(selected.attempt, undefined, stepId, selected);
    await selected.check();
    if (this.selected !== selected) return;
    return { ...detail, id:runId, links:[], failureDebug: detail.scene ? {reason:'历史记录仅供回看。'} : undefined };
  }
}

async function sealedRun(root: string, name: string) {
  const attempt = await historyAttempt(root, name);
  const { attemptDir } = attempt;
  const manifestBytes = async () => {
    const file = await localFile(attemptDir,'agent-manifest.json');
    if (!file) throw new Error(changed);
    return boundedRead(file,16 * 1024 * 1024);
  };
  const initial = await manifestBytes();
  const hash = replayFileHash(initial);
  const manifest = JSON.parse(initial.toString('utf8'));
  const trace = new LiveTrace(attemptDir);
  const review = await reviewRun(root,attempt,undefined,{ onTrace:(id,file,events) => trace.loadSealed(id,file,events) });
  const progress = trace.snapshot(true);
  if (!review.flows.length || !progress.steps.length) throw new Error(message);
  const result = await record(attemptDir,'result.json','runResult');
  const failure = typeof result?.failedStepId === 'string' ? trace.failureStep(result.failedStepId) : undefined;
  // The index and result may be replaced after opening a report. Bind them to
  // the exact immutable snapshot before and after each lazy payload read.
  const capture = async () => Promise.all(['result.json','evidence-index.json'].map(async name => {
    const file = await localFile(attemptDir,name);
    if (!file) throw new Error(changed);
    return replayFileHash(await boundedRead(file,16 * 1024 * 1024));
  }));
  const check = async () => {
    const current = await historyAttempt(root,name);
    if (current.attemptDir !== attemptDir || replayFileHash(await manifestBytes()) !== hash) throw new Error(changed);
    const [a,b] = await capture();
    for (const [file, expected] of [['result.json',a],['evidence-index.json',b]]) {
      const rows = manifest.files.filter((item:{path?:string}) => item?.path === file);
      if (rows.length !== 1 || rows[0].sha256 !== expected) throw new Error(changed);
    }
  };
  await check();
  const view = {
    archived:true, id:randomUUID(), active:false, artifacts:false, status:statuses[review.status], device:review.deviceId,
    name:path.basename(review.flows[0].file), date:name.slice(7,26), failure, release:review.released,
    failureReason:review.status === 'unknown' ? review.reason : undefined,
    progress:displayProgress(progress),
  };
  return { view, attempt, check, progress, failure };
}
