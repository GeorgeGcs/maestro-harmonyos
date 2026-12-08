import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { isMap, isSeq, parseAllDocuments } from 'yaml';

export function flowReferences(content: string): string[] {
  const refs: string[] = [];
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
      if (typeof runFlow === 'string' && runFlow) refs.push(runFlow);
      for (const nested of [runFlow, command.get('retry')]) {
        if (!isMap(nested)) continue;
        const file = nested.get('file');
        if (typeof file === 'string' && file) refs.push(file);
        commandLists.push(nested.get('commands'));
      }
      const repeat = command.get('repeat');
      if (isMap(repeat)) commandLists.push(repeat.get('commands'));
    }
  }
  return refs;
}

// VS Code document paths and path.resolve can disagree on drive-letter casing.
export function pathKey(file: string): string {
  return path.normalize(file).toLowerCase();
}

export async function listYamlFiles(directory: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) out.push(...await listYamlFiles(full));
    } else if (/\.ya?ml$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

// Breadth-first expansion of flow references with cycle protection.
export async function collectFlowFiles(seeds: string[], read: (file: string) => Promise<string | undefined>, maxFiles = 200): Promise<Set<string>> {
  const seen = new Set<string>();
  const seenKeys = new Set<string>();
  const queue = [...seeds];
  while (queue.length && seen.size < maxFiles) {
    const file = queue.shift()!;
    const key = pathKey(file);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    seen.add(file);
    const content = await read(file);
    if (content === undefined) continue;
    for (const ref of flowReferences(content)) {
      queue.push(path.resolve(path.dirname(file), ref));
    }
  }
  return seen;
}
