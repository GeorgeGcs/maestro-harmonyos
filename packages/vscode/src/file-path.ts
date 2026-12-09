import * as path from 'node:path';
import * as fs from 'node:fs/promises';

export function pathKey(file: string): string {
  const normalized = path.resolve(file);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

// Two spellings can refer to one editor input through a directory alias or the volume's casing rules.
export async function documentFileKey(file: string): Promise<string> {
  try {
    const stat = await fs.stat(file, { bigint: true });
    if (stat.ino !== 0n) return `inode:${stat.dev}:${stat.ino}`;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
  }
  return pathKey(file);
}

export async function matchesDocumentPath(file: string, ...sources: string[]): Promise<boolean> {
  const name = pathKey(file);
  if (sources.some(source => pathKey(source) === name)) return true;
  const [editor, ...candidates] = await Promise.all([file, ...sources].map(documentFileKey));
  return candidates.includes(editor);
}
