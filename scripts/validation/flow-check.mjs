import fs from 'node:fs/promises';
import path from 'node:path';
import { canonical, hash, inside, key, noLinks, readBytes, requireValue, samePath, systemPath } from './io.mjs';

const only = (value, names) => Object.keys(value).every(name => names.includes(name));

export function flowWarnings(checks) {
  if (checks === null) return ['Legacy CLI only parsed the Flow. Platform checks and automatic asset discovery are unavailable.'];
  // Shell logs need a location and code. Detailed diagnostics stay with the local inspection.
  return checks.flatMap(({ result }) => result.diagnostics.map(item => {
    const file = path.basename(item.file).replace(/[\r\n\x1b]/g, '_');
    const where = [file, item.line, item.column].filter(n => n !== undefined).join(':');
    const code = /^[A-Z0-9_]+$/.test(item.code) ? item.code : 'DEFERRED';
    return `${where} [${code}] HarmonyOS check deferred until execution.`;
  }));
}

// The installed CLI owns Flow semantics. These checks bind the result to files we
// can actually freeze, without interpreting YAML, conditions or script contents.
export function checkFlowResult(result, context = 'HarmonyOS Flow check failed before dispatch') {
  requireValue(result?.protocol === 'maestro.harmonyos.flow-check' && result.schemaVersion === 1 &&
    only(result, ['protocol', 'schemaVersion', 'status', 'diagnostics', 'assets']) &&
    ['passed', 'deferred', 'blocked', 'error'].includes(result.status) &&
    Array.isArray(result.diagnostics) && result.diagnostics.every(item =>
      ['error', 'warning'].includes(item?.severity) && typeof item.code === 'string' && item.code &&
      only(item, ['severity', 'code', 'message', 'file', 'line', 'column']) &&
      typeof item.message === 'string' && item.message && typeof item.file === 'string' && path.isAbsolute(item.file) &&
      [item.line, item.column].every(n => n === undefined || Number.isSafeInteger(n) && n > 0)) &&
    Array.isArray(result.assets) && result.assets.every(item =>
      ['screenshot', 'media', 'regions'].includes(item?.kind) && only(item, ['kind', 'path']) && typeof item.path === 'string' && path.isAbsolute(item.path)) &&
    new Set(result.assets.map(canonical)).size === result.assets.length,
  'Invalid HarmonyOS Flow check response.');
  const failure = result.diagnostics.find(item => item.severity === 'error');
  if (failure || result.status === 'blocked' || result.status === 'error') {
    const where = failure && [failure.file, failure.line, failure.column].filter(value => value !== undefined).join(':');
    throw new Error(context + ': ' +
      (failure ? `${where} [${failure.code}] ${failure.message}` : result.status));
  }
  requireValue((result.status === 'passed') === (result.diagnostics.length === 0), 'Inconsistent HarmonyOS Flow check status.');
  return result.assets;
}

async function checkedAssetPath(root, file) {
  requireValue(typeof file === 'string' && path.isAbsolute(file) &&
    (process.platform !== 'win32' || !file.slice(path.parse(file).root.length).includes(':')) &&
    inside(root, file), 'Flow asset escapes the selected Flow root.');
  await noLinks(file);
  return key(file);
}

/** Freeze exactly the files named by the checked Flows or explicitly supplied by the user. */
export async function freezeAssets(sourceRoot, assets, manual = []) {
  requireValue(manual.length <= 128, 'Handoff asset count exceeds its budget.');
  const files = new Map();
  async function add(file, kind) {
    file = systemPath(file);
    const identity = await checkedAssetPath(sourceRoot, file);
    let entry = files.get(identity);
    if (!entry) {
      requireValue(files.size < 128, 'Flow asset count exceeds its budget.');
      entry = { path: file, kinds: [] };
      files.set(identity, entry);
    }
    requireValue(kind !== 'manual' || !entry.kinds.includes(kind), 'Duplicate handoff dependency.');
    if (!entry.kinds.includes(kind)) entry.kinds.push(kind);
  }
  for (const asset of assets) await add(asset.path, asset.kind);
  for (const asset of manual) {
    requireValue(typeof asset === 'string' && asset.length > 0 && !path.parse(asset).root, '--handoff-asset must be relative to --flow-root.');
    await add(path.resolve(sourceRoot, asset), 'manual');
  }
  let total = 0;
  for (const entry of files.values()) {
    const bytes = await readBytes(entry.path, 4 * 1024 * 1024);
    total += bytes.length;
    requireValue(total <= 32 * 1024 * 1024, 'Flow assets exceed their total budget.');
    entry.sha256 = hash(bytes);
  }
  return [...files.values()];
}

/** null is an explicit legacy CLI result. Missing methods or malformed outputs must fail closed. */
export async function freezeFlowChecks(sourceRoot, flows, checks) {
  if (checks === null) return [];
  requireValue(Array.isArray(checks) && checks.length === flows.length && checks.every((entry, index) =>
    samePath(entry?.path, flows[index].path)), 'Offline checks do not match the selected Flows.');
  const assets = [];
  for (const entry of checks) {
    const selected = checkFlowResult(entry.result, 'Static Maestro parsing failed before dispatch');
    requireValue(Array.isArray(entry.assetPaths) && entry.assetPaths.length <= 128, 'Invalid static asset paths.');
    const present = new Set(selected.map(asset => key(asset.path)));
    for (const file of entry.assetPaths) {
      const identity = await checkedAssetPath(sourceRoot, file);
      if (present.delete(identity)) continue;
      // Only truly absent paths may be supplied by takeScreenshot or skipped conditions.
      const stat = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
      requireValue(!stat, 'A previously absent Flow asset appeared or was not checked.');
    }
    requireValue(present.size === 0, 'Checked asset is not referenced by its declared Flow.');
    assets.push(...selected);
  }
  return freezeAssets(sourceRoot, assets);
}

export async function verifyFlowChecks(unit, inspection, checks) {
  // Historical v3 evidence predates the native checker.
  if (checks === undefined && inspection.flowChecks === undefined && inspection.assets === undefined) return;
  requireValue(canonical(checks) === canonical(inspection.flowChecks), 'Offline checks differ from the retained parser response.');
  const assets = await freezeFlowChecks(unit.sourceRoot, unit.requiredTopLevelFlows, checks);
  requireValue(canonical(assets) === canonical(inspection.assets), 'Frozen Flow assets changed; create a new plan.');
}
