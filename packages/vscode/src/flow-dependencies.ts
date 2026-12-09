import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { isMap, isSeq, parseAllDocuments } from 'yaml';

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
