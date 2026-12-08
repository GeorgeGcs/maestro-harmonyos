import * as path from 'node:path';
import * as fs from 'node:fs/promises';

// Maestro flow references appear in these forms:
//   - runFlow: child.yaml            (scalar shorthand)
//   - runFlow: {file: child.yaml}    (flow mapping)
//   - runFlow:                       (block mapping, file key on a deeper line)
//       file: child.yaml
// `retry` has no scalar shorthand but supports both mapping forms.
const COMMAND_KEY = /^(\s*)-\s+(runFlow|retry)\s*:\s*(.*?)\s*$/;

export function flowReferences(content: string): string[] {
  const refs: string[] = [];
  let pendingIndent: number | undefined;
  for (const line of content.split(/\r?\n/)) {
    const command = COMMAND_KEY.exec(line);
    if (command) {
      const [, indentText, , rawValue] = command;
      if (rawValue === '' || rawValue.startsWith('#')) {
        pendingIndent = indentText.length;
        continue;
      }
      pendingIndent = undefined;
      const value = scalarValue(rawValue);
      if (value) refs.push(value);
      continue;
    }
    if (pendingIndent === undefined) continue;
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= pendingIndent) { pendingIndent = undefined; continue; }
    const file = /^file\s*:\s*(.*?)\s*$/.exec(trimmed);
    if (file) {
      const value = scalarValue(file[1]);
      if (value) refs.push(value);
      pendingIndent = undefined;
    }
  }
  return refs;
}

function scalarValue(raw: string): string | undefined {
  let value = raw.trim();
  if (value.startsWith('{')) {
    const file = /[{,]\s*file\s*:\s*([^,}]+)/.exec(value);
    if (!file) return undefined;
    value = file[1].trim();
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1) || undefined;
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1) || undefined;
  const comment = value.indexOf(' #');
  if (comment >= 0) value = value.slice(0, comment).trimEnd();
  return value || undefined;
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
