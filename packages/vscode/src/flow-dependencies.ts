import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { isMap, isScalar, isSeq, parseAllDocuments } from 'yaml';
import { pathKey } from './file-path';

type FlowReference = { kind: 'flow' | 'script'; file: string; start: number; end: number };

function references(content: string, malformed?: () => void): FlowReference[] {
  const found: FlowReference[] = [];
  const add = (kind: FlowReference['kind'], value: unknown) => {
    if (isScalar(value) && typeof value.value === 'string' && value.value && value.range) {
      found.push({ kind, file: value.value, start: value.range[0], end: value.range[1] });
    }
  };
  const commandLists: unknown[] = [];
  for (const { contents, errors } of parseAllDocuments(content, { prettyErrors: false })) {
    if (errors.length) malformed?.();
    if (isMap(contents)) commandLists.push(contents.get('onFlowStart'), contents.get('onFlowComplete'));
    else if (isSeq(contents)) commandLists.push(contents);
  }
  for (const commands of commandLists) {
    if (!isSeq(commands)) continue;
    for (const command of commands.items) {
      if (!isMap(command)) continue;
      const runFlow = command.get('runFlow', true);
      add('flow', runFlow);
      const runScript = command.get('runScript', true);
      add('script', isMap(runScript) ? runScript.get('file', true) : runScript);
      for (const nested of [runFlow, command.get('retry')]) {
        if (!isMap(nested)) continue;
        add('flow', nested.get('file', true));
        commandLists.push(nested.get('commands'));
      }
      const repeat = command.get('repeat');
      if (isMap(repeat)) commandLists.push(repeat.get('commands'));
    }
  }
  return found;
}

export function flowReferences(content: string): { flows: string[]; scripts: string[] } {
  const flows: string[] = [], scripts: string[] = [];
  for (const ref of references(content)) (ref.kind === 'flow' ? flows : scripts).push(ref.file);
  return { flows, scripts };
}

function inside(root: string, target: string) {
  const relative = path.relative(root, target);
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

// Navigation never evaluates expressions or follows a file link outside the opened project.
export async function referenceAt(content: string, offset: number, source: string, root: string) {
  const ref = references(content).find(item => item.start <= offset && offset < item.end);
  if (!ref || !inside(root, source) || /[\x00-\x1f:<>|?*]|\$\{/.test(ref.file) ||
      path.win32.isAbsolute(ref.file) || !(ref.kind === 'flow' ? /\.ya?ml$/i : /\.js$/i).test(ref.file)) return;
  const file = path.resolve(path.dirname(source), ref.file);
  if (!inside(root, file)) return;
  try {
    const base = await fs.realpath(root);
    const real = await fs.realpath(file);
    if (!inside(base, real) || !(await fs.stat(real)).isFile()) return;
    return { ...ref, file };
  } catch { return; }
}

export function parseSuiteInputs(directory: string, output: string): { config: string | null; flows: string[] } {
  const invalid = () => new Error('CLI 返回的套件文件清单无效，请检查插件和 CLI 版本。');
  let plan;
  try { plan = JSON.parse(output); } catch { throw invalid(); }
  const configs = ['config.yaml', 'config.yml'].map(name => pathKey(path.join(directory, name)));
  const inSuite = (file: unknown) => {
    if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0') || !/\.ya?ml$/i.test(file)) return false;
    const relative = path.relative(directory, file);
    return !!relative && !path.isAbsolute(relative) && !relative.startsWith('..' + path.sep) &&
      !configs.includes(pathKey(file));
  };
  if (plan?.schemaVersion !== 1 || !Array.isArray(plan.flows) || !plan.flows.length || plan.flows.length > 50_000 ||
      !plan.flows.every(inSuite) || !(plan.config === null ||
        (typeof plan.config === 'string' && path.isAbsolute(plan.config) && configs.includes(pathKey(plan.config))))) throw invalid();
  return { config: plan.config, flows: plan.flows };
}

export interface ScanIssue { file: string; reason: 'read' | 'parse' | 'dynamic' | 'limit' }

export async function collectFlowFiles(seeds: string[], read: (file: string) => Promise<string | undefined>, maxFiles = 200):
  Promise<{ files: string[]; complete: boolean; issue?: ScanIssue }> {
  let issue: ScanIssue | undefined;
  const discovered = new Map(seeds.map(file => [pathKey(file), file]));
  const scripts = new Map<string, string>();
  let scanned = 0;
  // Map iteration visits newly discovered paths after the ones already queued.
  for (const file of discovered.values()) {
    if (scanned >= maxFiles) {
      issue ??= { file, reason: 'limit' };
      break;
    }
    scanned++;
    const content = await read(file);
    if (content === undefined) {
      issue ??= { file, reason: 'read' };
      continue;
    }
    const refs = references(content, () => { issue ??= { file, reason: 'parse' }; });
    for (const ref of refs) {
      if (ref.file.includes('${')) {
        issue ??= { file, reason: 'dynamic' };
        continue;
      }
      const resolved = path.resolve(path.dirname(file), ref.file);
      const key = pathKey(resolved);
      if (ref.kind === 'script') scripts.set(key, resolved);
      else if (!discovered.has(key)) discovered.set(key, resolved);
    }
  }
  return { files: [...new Map([...discovered, ...scripts]).values()], complete: !issue, issue };
}
