import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { matchesDocumentPath } from './file-path';

const maxPngBytes = 32 * 1024 * 1024;

async function existing(file: string) {
  try { return await fs.lstat(file, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

async function baselineDestination(destination: string): Promise<string> {
  const folder = await fs.realpath(path.dirname(destination));
  for (let current = folder; ; current = path.dirname(current)) {
    if (/[/\\]artifacts[/\\]recorder$/i.test(current) ||
        await existing(path.join(current, 'evidence-index.json')) ||
        await existing(path.join(current, 'agent-manifest.json'))) {
      throw new Error('不能向运行证据目录写入基准图，请另选路径。');
    }
    if (current === path.dirname(current)) break;
  }
  return path.join(folder, path.basename(destination));
}

// Decode the temporary copy off the extension host's event loop. Only a positive
// result permits publication, including when the worker times out or exits early.
async function verifyPng(file: string): Promise<void> {
  const worker = new Worker(path.join(__dirname, 'baseline-png.js'), {
    workerData: { file, maxPngBytes }, resourceLimits: { maxOldGenerationSizeMb: 64 }, execArgv: [],
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await new Promise<unknown>((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('PNG 校验意外终止，未保存基准。')));
      timer = setTimeout(() => reject(new Error('PNG 校验超时，未保存基准。')), 15000);
    });
    if (result === 'limit') throw new Error('PNG 尺寸超过基准图解码上限，请选择较小的图片。');
    if (result !== 'valid') throw new Error('所选图片不是完整的 PNG。');
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export async function saveBaseline(source: string, destination: string, confirmOverwrite: () => Promise<boolean>): Promise<boolean> {
  const info = await fs.stat(source);
  if (!/\.png$/i.test(source) || !/\.png$/i.test(destination) || !info.isFile()) {
    throw new Error('请选择 .png 图片并保存为 .png 文件。');
  }
  if (info.size > maxPngBytes) throw new Error('所选 PNG 超过 32 MiB，请选择较小的图片。');
  const target = await baselineDestination(destination);
  const previous = await existing(target);
  if (previous && (!previous.isFile() || await matchesDocumentPath(source, target))) {
    throw new Error('不能覆盖原图或符号链接，请另选基准文件。');
  }
  if (previous && !await confirmOverwrite()) return false;
  const temporary = path.join(path.dirname(target), `.baseline-${randomUUID()}.tmp`);
  await fs.copyFile(source, temporary, fs.constants.COPYFILE_EXCL);
  try {
    await verifyPng(temporary);
    if (previous) {
      const current = await existing(target);
      if (!current?.isFile() || current.dev !== previous.dev || current.ino !== previous.ino || current.ctimeNs !== previous.ctimeNs ||
          current.size !== previous.size || current.mtimeNs !== previous.mtimeNs) throw new Error('目标文件已变化，请重新选择并确认。');
      await fs.rename(temporary, target);
    } else {
      // Never replace a file created while the save dialog was open.
      await fs.copyFile(temporary, target, fs.constants.COPYFILE_EXCL);
    }
    return true;
  } finally { await fs.rm(temporary, { force: true }); }
}
