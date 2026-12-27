import { execFile } from 'node:child_process';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { isMain } from './is-main.mjs';
import { requireValue } from './validation/io.mjs';

const execute = promisify(execFile);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const targets = ['harmonyos', 'openharmony'];
const fields = {
  distribution: 'const.product.os.dist.name',
  software: 'const.product.software.version',
  api: 'const.ohos.apiversion',
  type: 'const.product.devicetype',
};

async function readShell(hdc, args) {
  const result = await execute(hdc, args, {
    windowsHide: true, shell: false, encoding: 'utf8', timeout: 4500, maxBuffer: 256 * 1024,
  });
  if (result.stderr.trim()) throw new Error('Device returned a diagnostic.');
  return result.stdout;
}

// No UI data or broad parameter dump. Only parse the named public fields and
// command help; command availability alone cannot establish successful actions.
export async function probePlatform({ hdc, device, expect, imageRef }, read = readShell) {
  requireValue(typeof hdc === 'string' && path.isAbsolute(hdc) && !/^[\\/]{2}/.test(hdc) &&
    typeof device === 'string' && idPattern.test(device), 'Specify a local absolute HDC path and one device ID.');
  requireValue(targets.includes(expect), 'Use --expect harmonyos or --expect openharmony.');
  requireValue(typeof imageRef === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,95}$/.test(imageRef),
    'Use --image-ref with a public build label or an image digest. Keep download URLs and serial numbers private.');
  const unavailable = [];
  async function query(name, ...args) {
    try {
      const output = (await read(hdc, ['-t', device, 'shell', ...args])).trim();
      if (output) return output;
    } catch { /* Device output can contain unrelated identifiers. */ }
    unavailable.push(name);
    return '';
  }
  const params = {};
  for (const [field, key] of Object.entries(fields)) params[field] = await query(field, 'param', 'get', key);
  const ui = await query('uitest', 'uitest', 'help');
  const aa = await query('aa', 'aa', 'help');
  const bm = await query('bm', 'bm', 'help');
  const services = await query('services', 'hidumper', '-ls');
  const distribution = params.distribution.toLowerCase();
  const api = /^[1-9]\d{0,2}$/.test(params.api) ? Number(params.api) : null;
  const version = params.software.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}(?:\.\d{1,6})?\b/)?.[0] ?? null;
  const kind = /^emulator /i.test(params.software) ? 'emulator'
    : /^(?:phone|tablet)$/i.test(params.type) ? params.type.toLowerCase() : 'unknown';
  const hints = {
    layout: /^\s*dumpLayout\b/m.test(ui), screenshot: /^\s*screenCap\b/m.test(ui),
    tap: /\bclick\b/i.test(ui), swipe: /\bswipe\b/i.test(ui),
    text: /^\s*(?:inputText|text)\s+</m.test(ui), extendedLayout: /^\s*-e(?:\s|$)/m.test(ui.split(/\bdumpLayout\b/)[1]?.split(/\n\S/)[0] ?? ''),
    start: /^\s*start\b/m.test(aa), bundle: /^\s*dump\b/m.test(bm),
    windowManager: /\bWindowManagerService\b/.test(services),
    inputService: /\bMultimodalInput\b/i.test(services),
  };
  const identity = { distribution: targets.includes(distribution) ? distribution : 'unknown', api, version, kind };
  const mismatch = identity.distribution !== 'unknown' && identity.distribution !== expect;
  const required = ['layout', 'screenshot', 'tap', 'swipe', 'text', 'start', 'bundle', 'windowManager'];
  const missing = required.filter(key => !hints[key]);
  const status = mismatch ? 'distribution-mismatch' :
    (identity.distribution !== expect || !api || !version || unavailable.length || missing.length) ? 'incomplete' : 'inspected';
  return { schemaVersion: 1, status, expect, imageRef, identity, hints, unavailable, missing, uiExecution: 'not-run' };
}

if (isMain(import.meta)) {
  try {
    const { values } = parseArgs({ options: {
      hdc: { type: 'string' }, device: { type: 'string' }, expect: { type: 'string' }, 'image-ref': { type: 'string' },
    } });
    const record = await probePlatform({ hdc: values.hdc ?? process.env.MAESTRO_HARMONYOS_HDC, device: values.device,
      expect: values.expect, imageRef: values['image-ref'] });
    console.log(JSON.stringify(record, null, 2));
    if (record.status !== 'inspected') process.exitCode = 2;
  } catch (error) {
    console.error('Probe stopped:', error.code || error.message);
    process.exitCode = 1;
  }
}
