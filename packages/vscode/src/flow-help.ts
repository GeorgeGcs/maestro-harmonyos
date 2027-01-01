import { isMap, isScalar, isSeq, parseAllDocuments } from 'yaml';
import type { FlowDiagnostic } from './flow-check';
import schema from './flow-command-schema.json';
import catalog from './harmonyos-command-support.json';

type Help = { kind: '实验性' | '未支持' | '语法限制' | '参数限制' | '外部服务'; detail: string };
type LocatedHelp = Help & { start: number; end: number };

const limited = (detail: string): Help => ({ kind: '参数限制', detail });
const conditions = (detail: string): Help => ({ kind: '实验性', detail });
const unsupported = (detail: string): Help => ({ kind: '未支持', detail });
const recording = conditions('录屏默认关闭。选 host-frames 时需要 FFmpeg，选 huawei-system 时需要独占系统录屏服务。请成对使用 startRecording 和 stopRecording。');
const themeRead = conditions('读取系统主题需要 API 20 及以上、专用调试包和 MAESTRO_HARMONYOS_THEME_PROBE=true。应用可以单独切换主题。');
const theme = unsupported('系统设置和应用资源可能不同。请在受控应用里断言实际主题标识，截图亮度不能证明当前主题。');
const airplane = unsupported('鸿蒙驱动暂不能设置飞行模式。需要断网场景时请在测试前准备并核实网络状态。');
const location = unsupported('鸿蒙驱动暂不能注入定位或模拟路线。可在受控应用里配置固定位置。');

// Explanatory notes only. Schema, harmonyos-check and the selected device remain authoritative.
const notes = new Map<string, Help>([
  ['launchApp.clearKeychain', limited('鸿蒙不支持清除钥匙串。请省略 clearKeychain 或使用 false。')],
  ['pressKey', limited('当前配套驱动可用的键为 ' + catalog.pressKeys.join('、') + '。')],
  ['openLink', limited('autoVerify 不能为 true。使用 browser 时请传入 HTTP 或 HTTPS 链接。')],
  ['openLink.browser', limited('browser 为 true 时只接受 HTTP 或 HTTPS 链接。处理应用由设备选择。')],
  ['openLink.autoVerify', limited('鸿蒙不支持自动确认跳转。需要验证落地页时，请补充可见性断言。')],
  ['openLink.autoVerify.true', unsupported('不能设置 autoVerify 为 true。请核对链接并显式断言目标页面。')],
  ['doubleTapOn', limited('配套鸿蒙 CLI 对省略 delay 的双击使用一次原生手势。需要两次独立点击时用 tapOn 并指定 repeat。')],
  ['doubleTapOn.delay', limited('显式指定 delay 会分两次派发。设备通信也占用时间，无法保证页面识别为双击。')],
  ['killApp', limited('当前驱动按 stopApp 处理，不能用它模拟应用崩溃。')],
  ['setClipboard', limited('这段文字保存在 Maestro 当前流程的复制缓冲区中，pasteText 通过输入操作填入。')],
  ['setPermissions', conditions('每次只修改一项已声明的 user_grant 权限。需要 API 26 及以上和调试签名，使用 ' + catalog.permission.values.join(' 或 ') + '。')],
  ['clearState', conditions('清除应用本地数据。仅适用于允许清除数据的普通应用，原子化服务不可用。')],
  ['setOrientation', conditions('需要 UITest RPC 和支持旋转的前台页面。用例结束前请恢复原方向。')],
  ['addMedia', conditions('需要 HDC 文件传输和 mediatool。一次最多 32 个文件、合计 128 MiB，导入后文件会留在图库。')],
  ['startRecording', recording], ['stopRecording', recording],
  ['installApp', { kind: '语法限制', detail: '当前 Maestro 语法没有 installApp。请使用测试前准备 HAP 的入口或 harmonyos-prepare-app。' }],
  ['setLocation', location], ['travel', location],
  ['clearKeychain', unsupported('鸿蒙驱动没有清除钥匙串的等价操作。clearState 会清除应用数据，不能替代。')],
  ['setAirplaneMode', airplane], ['toggleAirplaneMode', airplane],
  ['assertDarkMode', themeRead], ['assertLightMode', themeRead], ['setDarkMode', theme], ['toggleDarkMode', theme],
]);

for (const [name, state] of Object.entries(catalog.commands)) {
  if (state === 'external') notes.set(name, { kind: '外部服务', detail: '需要配置服务和凭据。运行前请确认测试画面允许发送给该服务。' });
}
const usableKeys = new Set(catalog.pressKeys.map(key => key.toLowerCase()));
const keyNames = schema.commands.find(c => c.name === 'pressKey')!.shorthand!.values!;
const unavailableKey = unsupported('配套鸿蒙驱动尚未映射这个键。可用键为 ' + catalog.pressKeys.join('、') + '。');
for (const key of keyNames) {
  if (!usableKeys.has(key.toLowerCase())) notes.set('pressKey.' + key.toLowerCase(), unavailableKey);
}
export const commandHelp = (name: string): Help | undefined => notes.get(name);

export function optionKey(owner: string | undefined, property: string) {
  if (owner === 'launchApp') return launchOption(property);
  if (owner === 'setPermissions' && property === 'permissions') return 'setPermissions';
  if (owner === 'openLink' && ['browser', 'autoVerify'].includes(property)) return 'openLink.' + property;
  if (owner === 'pressKey' && property === 'key') return 'pressKey';
  if (owner === 'doubleTapOn' && property === 'delay') return 'doubleTapOn.delay';
}

export function choiceKey(owner: string | undefined, property: string | undefined, value: string) {
  if (owner === 'pressKey' && (!property || property === 'key')) return 'pressKey.' + value.toLowerCase();
  if (owner === 'action' && !property && value === 'clearKeychain') return 'clearKeychain';
  if (value === 'true' && owner === 'openLink' && property === 'autoVerify') return 'openLink.autoVerify.true';
  if (value === 'true' && owner === 'launchApp' && property === 'clearKeychain') return 'clearKeychain';
}

function launchOption(name: string): string | undefined {
  if (name === 'permissions') return 'setPermissions';
  if (name === 'clearState') return name;
  if (name === 'clearKeychain') return 'launchApp.clearKeychain';
}

function locate(node: unknown, offset: number, name?: string): LocatedHelp | undefined {
  if (!isScalar(node) || (!name && typeof node.value !== 'string') || !node.range ||
      offset < node.range[0] || offset >= node.range[1]) return;
  const info = commandHelp(name ?? String(node.value));
  if (info) return { ...info, start: node.range[0], end: node.range[1] };
}

function steps(node: unknown, offset: number, depth = 0): LocatedHelp | undefined {
  if (!isSeq(node) || depth > 48) return;
  for (const child of node.items) {
    const direct = locate(child, offset);
    if (direct) return direct;
    if (!isMap(child)) continue;
    for (const { key, value } of child.items) {
      if (!isScalar(key) || typeof key.value !== 'string') continue;
      // Offline diagnostics may point at the owner line of a multi-line argument.
      // Resolve known literal settings only. Expressions remain runtime-dependent.
      let ownerHint: string | undefined;
      if (isMap(value) && key.value === 'launchApp') {
        if (value.get('clearKeychain') === true) ownerHint = 'clearKeychain';
        else if (value.has('permissions')) ownerHint = 'setPermissions';
        else if (value.get('clearState') === true) ownerHint = 'clearState';
      } else if (isMap(value) && key.value === 'openLink' && value.get('autoVerify') === true) {
        ownerHint = 'openLink.autoVerify.true';
      }
      const note = locate(key, offset, ownerHint);
      if (note) return note;
      if (isScalar(value)) {
        const name = choiceKey(key.value, undefined, String(value.value));
        const info = name && locate(value, offset, name);
        if (info) return info;
      }
      if (!isMap(value)) continue;
      for (const arg of value.items) {
        if (!isScalar(arg.key) || typeof arg.key.value !== 'string') continue;
        const name = optionKey(key.value, arg.key.value);
        const help = name && locate(arg.key, offset, name);
        if (help) return help;
        if (name === 'setPermissions' && isMap(arg.value)) {
          for (const entry of arg.value.items) {
            const hint = locate(entry.key, offset, name) ?? locate(entry.value, offset, name);
            if (hint) return hint;
          }
        }
        if (!isScalar(arg.value)) continue;
        const label = choiceKey(key.value, arg.key.value, String(arg.value.value));
        const detail = label && locate(arg.value, offset, label);
        if (detail) return detail;
      }
      if (key.value === 'runFlow' || key.value === 'retry' || key.value === 'repeat') {
        const inner = steps(value.get('commands', true), offset, depth + 1);
        if (inner) return inner;
      }
    }
  }
}

// Keep at most one parsed tree per document version in the caller. Advisory help must not
// trigger file resolution, evaluation or an extra CLI invocation.
export function createFlowHelp(source: string) {
  const empty = { at: (_position: number): LocatedHelp | undefined => undefined,
    onLine: (_line: number): string | undefined => undefined };
  if (source.length > 1024 * 1024 || !source.includes('appId')) return empty;
  let docs;
  try { docs = parseAllDocuments(source, { prettyErrors: false }); }
  catch { return empty; }
  if (docs.length !== 2 || docs.some(doc => doc.errors.length)) return empty;
  const header = docs[0].contents, commands = docs[1].contents;
  if (!isMap(header) || !header.has('appId')) return empty;

  function at(offset: number): LocatedHelp | undefined {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= source.length) return;
    return steps(commands, offset) ?? steps(start, offset) ?? steps(end, offset);
  }
  const start = header.get('onFlowStart', true), end = header.get('onFlowComplete', true);
  function onLine(line: number): string | undefined {
    if (!Number.isSafeInteger(line) || line < 1 || line > source.length + 1) return;
    let offset = 0;
    for (let i = 1; i < line; i++) {
      const next = source.indexOf('\n', offset);
      if (next < 0) return;
      offset = next + 1;
    }
    const until = source.indexOf('\n', offset);
    const row = source.slice(offset, until < 0 ? source.length : until);
    const tokens = row.matchAll(/[a-zA-Z][a-zA-Z0-9]*/g);
    // Try the alias or inline value before the generic command name. Selector text
    // and comments never acquire the meaning of a command through a word match.
    const command = tokens.next().value;
    if (!command) return;
    const value = tokens.next().value;
    return (value && at(offset + value.index)?.detail) ?? at(offset + command.index)?.detail;
  }
  return { at, onLine };
}

// Scope the parse cache to this set of checked inputs. Never read a referenced path
// on behalf of an untrusted diagnostic. Both hosts supply only their own checked text.
export function diagnosticHint(checkedSource: (file: string) => string | undefined) {
  const files = new Map<string, ReturnType<typeof createFlowHelp> | undefined>();
  return ({ code, file, line }: Pick<FlowDiagnostic, 'code' | 'file' | 'line'>): string | undefined => {
    if (!line || (code !== 'UNSUPPORTED_COMMAND' && code !== 'INVALID_ARGUMENT')) return;
    if (!files.has(file)) {
      const source = checkedSource(file);
      files.set(file, source ? createFlowHelp(source) : undefined);
    }
    return files.get(file)?.onLine(line);
  };
}

export function helpAt(source: string, offset: number): LocatedHelp | undefined {
  return createFlowHelp(source).at(offset);
}

export function helpOnLine(source: string, line: number): string | undefined {
  return createFlowHelp(source).onLine(line);
}
