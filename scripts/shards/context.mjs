import { digestPattern, hash, readBytes, requireValue, uniqueJson } from '../validation/io.mjs';

const deviceFields = ['kind', 'system', 'version', 'api', 'backend', 'widthPx', 'heightPx', 'densityDpi', 'locale', 'theme'];
const common = ['runnerSha256', 'hapSha256', 'dataVersion'];
export const variations = [...common, ...deviceFields, 'assignment'];

function fields(value, keys) {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)),
  'Unexpected fields in the environment record.');
}
const digest = value => typeof value === 'string' && digestPattern.test(value);
const bounded = (value, max) => Number.isSafeInteger(value) && value > 0 && value <= max;
const token = (value, pattern) => typeof value === 'string' && pattern.test(value);

// These are operator declarations, never inferred from a file name, a device ID
// or a run duration. Normalize property order, preserve the device slot order.
export function normalizeEnvironment(value) {
  fields(value, [...common, 'devices']);
  requireValue(digest(value.runnerSha256) && digest(value.hapSha256) &&
    token(value.dataVersion, /^[\p{L}\p{N}_.-]{1,96}$/u), 'Invalid runner, HAP or test data version.');
  requireValue(Array.isArray(value.devices) && value.devices.length >= 1 && value.devices.length <= 16,
    'Supply the environment of every device position.');
  const devices = value.devices.map(d => {
    fields(d, deviceFields);
    requireValue(['emulator', 'phone', 'tablet', 'pc', 'other'].includes(d.kind) &&
      ['HarmonyOS', 'OpenHarmony'].includes(d.system) && token(d.version, /^[\d][\w.+()-]{0,63}$/) &&
      bounded(d.api, 999) && ['rpc', 'hdc', 'mixed'].includes(d.backend) &&
      bounded(d.widthPx, 32768) && bounded(d.heightPx, 32768) && bounded(d.densityDpi, 4096) &&
      token(d.locale, /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/) &&
      ['light', 'dark'].includes(d.theme), 'Invalid device environment.');
    return Object.fromEntries(deviceFields.map(k => [k, d[k]]));
  });
  return { runnerSha256: value.runnerSha256, hapSha256: value.hapSha256, dataVersion: value.dataVersion, devices };
}

export async function readContext(file, vary, comparing) {
  requireValue(vary === undefined || (file && comparing && variations.includes(vary)),
    'Declare a single known --vary field with --context and both groups.');
  if (file === undefined) return null;
  const bytes = await readBytes(file, 1024 * 1024);
  const record = uniqueJson(bytes);
  fields(record, ['schemaVersion', 'groups']);
  requireValue(record.schemaVersion === 1 && Array.isArray(record.groups) &&
    record.groups.length >= 1 && record.groups.length <= 200, 'Expected 1 to 200 environment groups.');
  const profiles = new Map();
  for (const group of record.groups) {
    fields(group, ['environment', 'summaries']);
    const value = normalizeEnvironment(group.environment);
    const key = hash(JSON.stringify(value));
    requireValue(Array.isArray(group.summaries) && group.summaries.length >= 1 && group.summaries.length <= 200,
      'Every environment must name its summary SHA-256 values.');
    for (const id of group.summaries) {
      requireValue(digest(id) && !profiles.has(id) && profiles.size < 200, 'Invalid or duplicate summary SHA-256.');
      profiles.set(id, { key, value });
    }
  }
  return { profiles, digest: hash(bytes), vary: vary ?? null };
}

export function bindEnvironment(context, summarySha256, shards, warnings) {
  if (!context) return null;
  const profile = context.profiles.get(summarySha256);
  requireValue(profile, 'The context does not cover this exact batch summary.');
  const { devices } = profile.value;
  requireValue(devices.length === shards.length, 'Device positions do not match the environment record.');
  for (const shard of shards) {
    const t = shard.evidence.totals;
    const mode = devices[shard.index - 1].backend;
    const rpc = t.rpcOk + t.rpcFailed > 0;
    const hdc = t.hdcOk + t.hdcFailed > 0;
    if (!rpc && !hdc) warnings.add('BACKEND_UNOBSERVED');
    else if (mode !== (rpc && hdc ? 'mixed' : rpc ? 'rpc' : 'hdc')) warnings.add('BACKEND_MISMATCH');
  }
  return profile;
}

export function differentFields(a, b) {
  const differences = common.filter(key => a[key] !== b[key]);
  if (a.devices.length !== b.devices.length) differences.push('devices');
  else for (const key of deviceFields) {
    if (a.devices.some((d, i) => d[key] !== b.devices[i][key])) differences.push(key);
  }
  return differences;
}
