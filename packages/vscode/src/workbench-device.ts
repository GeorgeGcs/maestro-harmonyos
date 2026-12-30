import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createRunDirectory, ToolSettings } from './launcher';
import { replayFileHash } from './replay-evidence';
import type { TouchLayouts } from './touch-import';
import { verifyTouchIdle } from './touch-recording';

export function hdc(tools: ToolSettings): string {
  return tools.hdcPath || process.env.MAESTRO_HARMONYOS_HDC || 'hdc';
}
export async function archiveTouch(directory: string, events: Buffer, layouts: TouchLayouts): Promise<void> {
  await fs.writeFile(path.join(directory, 'uitest-record.log'), events, { flag: 'wx', flush: true });
  if (layouts.initial || Object.keys(layouts.after).length) {
    await fs.writeFile(path.join(directory, 'uitest-layouts.json'), JSON.stringify({
      schemaVersion: 1, recordSha256: replayFileHash(events), layouts,
    }), { flag: 'wx', flush: true });
  }
}

/** Run under the CLI touch reservation. Keep the previous recording before allowing reuse. */
export async function recoverRecording(root: string, tools: ToolSettings, deviceId: string, owner?: string) {
  let savedFile: string | undefined;
  const { recovered, retainedPath } = await verifyTouchIdle(hdc(tools), deviceId, async (events, layouts) => {
    const directory = await createRunDirectory(root, 'touch-recovery');
    await archiveTouch(directory, events, layouts);
    savedFile = path.join(directory, 'uitest-record.log');
  }, owner);
  return { recovered, retainedPath, savedFile };
}
