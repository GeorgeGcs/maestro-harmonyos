import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Node 22.12 does not expose import.meta.main. Its module URL normally uses
// the physical filename, while argv[1] keeps the path supplied by the caller.
export function isMain(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  const entry = process.argv[1];
  if (!entry) return false;
  if (meta.url === pathToFileURL(entry).href) return true;
  try { return meta.url === pathToFileURL(realpathSync(entry)).href; }
  catch { return false; }
}
