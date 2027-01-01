import * as path from 'node:path';
import { pathKey } from './file-path';
import type { DebugTarget } from './flow-debug';
import { collectFlowFiles } from './flow-dependencies';
import type { InteractiveRun } from './interactive-run';
import { boundedRead, localFile, replayFileHash } from './replay-evidence';
import { reviewRun, type TraceLocation } from './run-review';

const changed = '入口或依赖已修改，无法复现原执行位置。请保存后重新运行。';
const unsafe = '无法核对所选步骤或设备释放状态，请查看原报告。';
const limit = 8 * 1024 * 1024;

// A loop can visit the same child many times. Count line endings once per
// source, keeping only the offsets that actually appear in the failed run.
function mapLines(text: string, offsets: Set<number>): Map<number, number> {
  const lines = new Map<number, number>();
  let i = 0, line = 1;
  for (const offset of [...offsets].sort((a,b) => a - b)) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= text.length) throw new Error(unsafe);
    while (i < offset) {
      if (text[i] === '\r' || text[i] === '\n' && text[i - 1] !== '\r') line++;
      i++;
    }
    lines.set(offset,line);
  }
  return lines;
}

/** Only read static dependencies of the original entry below the open project.
 * Never take a filename, line number or command from the browser or webview. */
export async function checkedPath(root: string, entry: string, hashes: Map<string, string>, trace: TraceLocation[],
    signal?: AbortSignal): Promise<DebugTarget[]> {
  const docs = new Map<string, string>();
  let size = 0;
  const read = async (file: string) => {
    signal?.throwIfAborted();
    const key = pathKey(file);
    const relative = path.relative(root, file).split(path.sep).join('/');
    const resolved = hashes.has(key) && await localFile(root, relative);
    if (!resolved || pathKey(resolved) !== key) throw new Error(changed);
    const bytes = await boundedRead(resolved, limit).catch(() => undefined);
    if (!bytes || replayFileHash(bytes) !== hashes.get(key)) throw new Error(changed);
    size += bytes.length;
    if (size > 64 * 1024 * 1024) throw new Error('入口与依赖超过 64 MiB，请手动调试。');
    const content = bytes.toString('utf8');
    docs.set(key, content);
    return content;
  };
  const scan = await collectFlowFiles([entry], read);
  if (!scan.complete || scan.files.length > 200) throw new Error('无法确认全部静态依赖，请手动调试。');
  for (const file of scan.files) if (!docs.has(pathKey(file))) await read(file);
  if (docs.size !== hashes.size || !trace.length) throw new Error(changed);
  const offsets = new Map<string, Set<number>>();
  for (const { file, hash, offset } of trace) {
    const key = pathKey(file);
    if (!docs.has(key) || !/\.ya?ml$/i.test(file) || hashes.get(key) !== hash) throw new Error(changed);
    if (!offsets.has(key)) offsets.set(key, new Set());
    offsets.get(key)!.add(offset);
  }
  const lines = new Map<string, Map<number, number>>();
  for (const [key, positions] of offsets) lines.set(key, mapLines(docs.get(key)!, positions));
  return trace.map(({ file, hash, offset, command }) => ({
    file, hash, command, line: lines.get(pathKey(file))!.get(offset)!,
  }));
}

export async function failureDebugPlan(run: InteractiveRun | undefined, id: unknown, stepId: unknown, completed = false) {
  if (!run || run.viewId !== id || typeof stepId !== 'string' || !stepId ||
      (completed ? run.status !== '通过' || !!run.failure : run.status !== '失败' || run.failure !== stepId) ||
      !run.attempt || !run.releaseConfirmed || !await run.canRepeat()) throw new Error(unsafe);
  const { root, input, connection } = run.request;
  const entry = input.flowPath;
  if (!entry || input.yaml !== undefined || input.additionalFlows?.length || input.hapPreparation ||
      input.gitSelection || !/\.ya?ml$/i.test(entry)) {
    throw new Error('请用已保存的单个入口运行，暂不支持草稿、套件和安装任务。');
  }
  const review = await reviewRun(root, run.attempt, stepId, { completed });
  if (review.reason) throw new Error(review.reason);
  if (review.deviceId !== connection.deviceId || !review.released || review.status !== (completed ? 'passed' : 'failed') ||
      review.flows.length !== 1 || review.sources.length !== 1 || review.sources[0] !== pathKey(entry) ||
      pathKey(path.resolve(root, review.flows[0].file)) !== pathKey(entry) || !review.debugPath?.length) throw new Error(unsafe);
  const target = review.debugPath.at(-1)!;
  const live = run.progress.steps.find(step => step.id === stepId && step.state === (completed ? '通过' : '失败'));
  if (!live?.source || live.source.sha256 !== target.hash || live.source.offset !== target.offset ||
      pathKey(live.source.identity) !== pathKey(target.file) || live.command !== target.command) throw new Error(unsafe);
  const route = await checkedPath(root, entry, review.files, review.debugPath);
  const verify = async (signal?: AbortSignal) => {
    if (!await run.canRepeat()) throw new Error(unsafe);
    await checkedPath(root, entry, review.files, review.debugPath!, signal);
  };
  return { entry, route, verify, device: connection.deviceId, previous: run.attempt.attemptId };
}
