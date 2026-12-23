import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { matchesDocumentPath } from './file-path';
import { readRange } from './replay-evidence';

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

// Check the PNG header and end marker without loading an entire high-resolution screen into the extension host.
async function verifyPng(file: string): Promise<void> {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const head = await readRange(handle, 0, 24);
    if (size < 57 || head.length !== 24 || head.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
        !head.readUInt32BE(16) || !head.readUInt32BE(20) ||
        (await readRange(handle, size - 12, 12)).toString('hex') !== '0000000049454e44ae426082') {
      throw new Error('所选图片不是完整的 PNG。');
    }
  } finally { await handle.close(); }
}

export async function saveBaseline(source: string, destination: string, confirmOverwrite: () => Promise<boolean>): Promise<boolean> {
  if (!/\.png$/i.test(source) || !/\.png$/i.test(destination) || !(await fs.stat(source)).isFile()) {
    throw new Error('请选择 .png 图片并保存为 .png 文件。');
  }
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
