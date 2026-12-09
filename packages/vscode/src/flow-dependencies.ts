import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { isMap, isSeq, parseAllDocuments } from 'yaml';
import { pathKey } from './file-path';

export function flowReferences(content: string): { flows: string[]; scripts: string[] } {
  const flows: string[] = [], scripts: string[] = [];
  const commandLists: unknown[] = [];
  for (const { contents } of parseAllDocuments(content, { prettyErrors: false })) {
    if (isMap(contents)) commandLists.push(contents.get('onFlowStart'), contents.get('onFlowComplete'));
    else if (isSeq(contents)) commandLists.push(contents);
  }
  for (const commands of commandLists) {
    if (!isSeq(commands)) continue;
    for (const command of commands.items) {
      if (!isMap(command)) continue;
      const runFlow = command.get('runFlow');
      if (typeof runFlow === 'string' && runFlow) flows.push(runFlow);
      const runScript = command.get('runScript');
      const script = isMap(runScript) ? runScript.get('file') : runScript;
      if (typeof script === 'string' && script) scripts.push(script);
      for (const nested of [runFlow, command.get('retry')]) {
        if (!isMap(nested)) continue;
        const file = nested.get('file');
        if (typeof file === 'string' && file) flows.push(file);
        commandLists.push(nested.get('commands'));
      }
      const repeat = command.get('repeat');
      if (isMap(repeat)) commandLists.push(repeat.get('commands'));
    }
  }
  return { flows, scripts };
}

export async function listYamlFiles(directory: string, { maxEntries = 50_000, maxDepth = 32 } = {}): Promise<string[]> {
  const out: string[] = [];
  let entries = 0;
  async function visit(folder: string, depth: number): Promise<void> {
    if (depth > maxDepth) throw new Error('Flow 目录层级过深，请直接打开要运行的 YAML 文件。');
    for await (const entry of await fs.opendir(folder)) {
      if (++entries > maxEntries) throw new Error('Flow 目录文件过多，请直接打开要运行的 YAML 文件。');
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) await visit(full, depth + 1);
      } else if (/\.ya?ml$/i.test(entry.name) && (entry.isFile() ||
        (entry.isSymbolicLink() && (await fs.stat(full).catch(() => undefined))?.isFile()))) {
        out.push(full);
      }
    }
  }
  await visit(directory, 0);
  return out.sort();
}

export async function collectFlowFiles(seeds: string[], read: (file: string) => Promise<string | undefined>, maxFiles = 200):
  Promise<{ files: string[]; complete: boolean }> {
  const discovered = new Map(seeds.map(file => [pathKey(file), file]));
  const scripts = new Map<string, string>();
  let scanned = 0;
  // Map iteration visits newly discovered paths after the ones already queued.
  for (const file of discovered.values()) {
    if (scanned >= maxFiles) break;
    scanned++;
    const content = await read(file);
    if (content === undefined) continue;
    const refs = flowReferences(content);
    for (const ref of refs.flows) {
      const resolved = path.resolve(path.dirname(file), ref);
      const key = pathKey(resolved);
      if (!discovered.has(key)) discovered.set(key, resolved);
    }
    for (const ref of refs.scripts) {
      const resolved = path.resolve(path.dirname(file), ref);
      scripts.set(pathKey(resolved), resolved);
    }
  }
  return { files: [...new Map([...discovered, ...scripts]).values()], complete: scanned === discovered.size };
}
