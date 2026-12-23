import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { hash, noLinks, readBytes, hashFile, inside, key, requireValue, samePath, systemPath } from '../../scripts/validation/io.mjs';
import { checkFlowResult, freezeAssets } from '../../scripts/validation/flow-check.mjs';

const execute = promisify(execFile);

// On Windows an older JDK can turn an unencodable character into '?' and
// expand it to a different file before Maestro sees the original arguments.
// Quote every CRT argument, including a launcher path containing spaces.
export function spawnHandoff(java, args, env) {
  const options = { env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
  if (process.platform !== 'win32') return spawn(java, args, options);
  const quote = arg => '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
  return spawn(java, args.map(quote), { ...options, windowsVerbatimArguments: true, argv0: quote(java) });
}

export function flowEnvironment(appId, entries = []) {
  const values = Object.create(null);
  for (const entry of entries) {
    const at = entry.indexOf('='), name = entry.slice(0, at);
    requireValue(at > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !entry.includes('\0'), 'Use --env NAME=value.');
    requireValue(!['MAESTRO_SHARD_ID', 'MAESTRO_SHARD_INDEX'].includes(name), 'Internal Maestro parameters cannot be overridden.');
    requireValue(!Object.hasOwn(values, name), `Duplicate handoff parameter: ${name}`);
    values[name] = entry.slice(at + 1);
  }
  requireValue(!Object.hasOwn(values, 'APP_ID') || values.APP_ID === appId, 'APP_ID must match --app.');
  values.APP_ID = appId;
  return { values, args: Object.entries(values).flatMap(([name, value]) => ['-e', `${name}=${value}`]) };
}

/** Parse and copy the exact static dependency set before creating any device session. */
export async function prepareHandoff({ flow, sourceRoot = path.dirname(path.resolve(flow)), java, cliDirectory, environment,
  directory, assets = [], processEnvironment = process.env, timeoutMs = 20000 }) {
  flow = systemPath(flow); sourceRoot = systemPath(sourceRoot); directory = path.resolve(directory);
  requireValue(inside(sourceRoot, flow), 'Handoff Flow must be below --flow-root.');
  await noLinks(sourceRoot); await noLinks(directory); await readBytes(flow, 4 * 1024 * 1024);
  const helper = fileURLToPath(new URL('./InspectHandoff.java', import.meta.url));
  const library = path.resolve(cliDirectory, 'lib');
  const jars = (await fs.readdir(library)).filter(name => name.endsWith('.jar')).sort();
  requireValue(jars.length > 0, 'A complete CLI distribution is required.');
  const tools = await Promise.all([helper, ...jars.map(name => path.join(library, name))].map(async file => ({ path: file, sha256: await hashFile(file) })));
  await fs.mkdir(directory, { recursive: true });
  const requestPath = path.join(directory, 'request.json'), responsePath = path.join(directory, 'response.json');
  const names = [...new Set([...Object.keys(environment.values), ...Object.keys(processEnvironment)
    .filter(name => name.startsWith('MAESTRO_') && processEnvironment[name] && !['MAESTRO_SHARD_ID', 'MAESTRO_SHARD_INDEX'].includes(name))])];
  await fs.writeFile(requestPath, JSON.stringify({ flow, sourceRoot, environmentNames: names }), { flag: 'wx' });
  let failed, stdout = '', stderr = '';
  // JDK 17 on Windows can lose characters in command-line arguments. The working
  // directory and environment reach Java through the operating system's Unicode APIs.
  const executable = path.dirname(java) !== '.' || java.startsWith('.') ? path.resolve(java) : java;
  const helperDirectory = path.dirname(helper);
  const legacyClasspath = process.platform === 'win32' && /[^\x20-\x7e]/.test(library);
  const classpath = legacyClasspath ? path.relative(helperDirectory, library) || '.' : library;
  try { ({ stdout, stderr } = await execute(executable, ['-Dfile.encoding=UTF-8', '--class-path', path.join(classpath, '*'), 'InspectHandoff.java'], {
    cwd: helperDirectory, env: { ...processEnvironment, HANDOFF_INSPECTION: directory },
    windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024,
  })); }
  catch (error) { failed = error; stdout = error.stdout ?? ''; stderr = error.stderr ?? ''; }
  await fs.writeFile(path.join(directory, 'parser.stdout.log'), stdout, { flag: 'wx' });
  await fs.writeFile(path.join(directory, 'parser.stderr.log'), stderr, { flag: 'wx' });
  const classpathHint = legacyClasspath && /Error decoding percent encoded characters|package .* does not exist|NoClassDefFoundError/.test(stderr)
    ? ' Try installing the CLI in a path containing only ASCII characters for Windows JDK 17.' : '';
  requireValue(!failed, `Handoff check failed before connecting: ${stderr.trim() || failed?.message || ''}${classpathHint}`);
  const response = await readBytes(responsePath, 4 * 1024 * 1024);
  const inspection = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(response));
  requireValue(inspection.protocol === 'maestro.harmonyos.handoff-inspection' && inspection.schemaVersion === 1 &&
    samePath(inspection.flow, flow) && inspection.scriptsExecuted === false && Array.isArray(inspection.dependencies) &&
    inspection.dependencies.length > 0 && inspection.dependencies.length <= 512, 'Invalid handoff inspection.');
  requireValue(inspection.dependencies.every(entry => ['yaml', 'script'].includes(entry?.kind)), 'Invalid handoff dependency kind.');
  const automatic = inspection.flowCheck === null ? [] : checkFlowResult(inspection.flowCheck, 'Handoff check failed before connecting');
  const frozenAssets = await freezeAssets(sourceRoot, automatic, assets);
  const dependencies = [...inspection.dependencies, ...frozenAssets.map(entry => ({ ...entry, kind: 'asset' }))];
  const frozenRoot = path.join(directory, 'sources'), sources = [], seen = new Set(); let total = 0;
  await fs.mkdir(frozenRoot);
  for (const entry of dependencies) {
    requireValue(typeof entry.path === 'string' && path.isAbsolute(entry.path) && inside(sourceRoot, entry.path) &&
      /^[a-f0-9]{64}$/.test(entry.sha256), 'Dependency escapes the selected Flow root.');
    const relative = path.relative(sourceRoot, systemPath(entry.path)), identity = relative.toLowerCase();
    requireValue(!seen.has(identity), 'Duplicate handoff dependency.'); seen.add(identity);
    const bytes = await readBytes(entry.path, 4 * 1024 * 1024); total += bytes.length;
    requireValue(total <= 32 * 1024 * 1024 && hash(bytes) === entry.sha256, 'Handoff source changed or exceeds its budget.');
    const target = path.join(frozenRoot, relative);
    requireValue(inside(frozenRoot, target), 'Dependency escapes the frozen Flow root.');
    await noLinks(target); await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes, { flag: 'wx' });
    sources.push({ path: target, relative, sha256: entry.sha256, kind: entry.kind,
      ...(entry.kind === 'asset' ? { assetKinds: entry.kinds } : {}) });
  }
  requireValue(sources.some(item => samePath(item.path, path.join(frozenRoot, path.relative(sourceRoot, flow)))), 'Inspection omitted the selected Flow.');
  const plan = { schemaVersion: 1, originalFlow: flow, flow: path.join(frozenRoot, path.relative(sourceRoot, flow)),
    sources, tools, inspection: { path: responsePath, sha256: hash(response) }, flowCheck: inspection.flowCheck,
    env: environment.values, envArgs: environment.args, scriptsExecuted: false, variableCheck: inspection.variableCheck };
  await verifyHandoff(plan);
  await fs.writeFile(path.join(directory, 'plan.json'), JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
  return plan;
}

export async function verifyHandoff(plan) {
  for (const entry of [...plan.tools, ...plan.sources, plan.inspection]) requireValue(await hashFile(entry.path) === entry.sha256,
    'Frozen handoff input or parser changed; no CLI handoff was started.');
  // An added source image could shadow a screenshot produced by the Flow itself.
  // Check only the copy's known directories, never the original project tree.
  const root = key(path.join(path.dirname(plan.inspection.path), 'sources')), members = new Map();
  for (const source of plan.sources) {
    requireValue(inside(root, source.path), 'Frozen handoff source escapes its directory.');
    for (let file = key(source.path); file !== root; file = path.dirname(file)) {
      const directory = path.dirname(file);
      requireValue(directory !== file, 'Unexpected frozen handoff source path.');
      if (!members.has(directory)) members.set(directory, new Set());
      members.get(directory).add(path.basename(file));
    }
  }
  for (const [directory, names] of members) {
    const entries = await fs.readdir(directory);
    requireValue(entries.length === names.size && entries.every(name => names.has(process.platform === 'win32' ? name.toLowerCase() : name)),
      'Frozen handoff file set changed.');
  }
}
