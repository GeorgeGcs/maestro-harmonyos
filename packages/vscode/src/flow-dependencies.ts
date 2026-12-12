import * as path from 'node:path';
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
