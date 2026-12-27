import { isMap, isScalar, isSeq, parseAllDocuments } from 'yaml';

type Help = { kind: '实验性' | '未支持' | '语法限制'; detail: string };
type LocatedHelp = Help & { start: number; end: number };

const conditions = (detail: string): Help => ({ kind: '实验性', detail });
const unsupported = (detail: string): Help => ({ kind: '未支持', detail });
const recording = conditions('录屏默认关闭。选 host-frames 时需要 FFmpeg，选 huawei-system 时需要独占系统录屏服务。请成对使用 startRecording 和 stopRecording。');
const theme = unsupported('系统设置和应用资源可能不同。请在受控应用里断言实际主题标识，截图亮度不能证明当前主题。');
const airplane = unsupported('鸿蒙驱动暂不能设置飞行模式。需要断网场景时请在测试前准备并核实网络状态。');
const location = unsupported('鸿蒙驱动暂不能注入定位或模拟路线。可在受控应用里配置固定位置。');

// Explanatory notes only. Schema, harmonyos-check and the selected device remain authoritative.
const notes = new Map<string, Help>([
  ['setPermissions', conditions('每次只修改一项已声明的 user_grant 权限。需要 API 26 及以上和调试签名，支持 allow 或 deny。')],
  ['clearState', conditions('清除应用本地数据。仅适用于允许清除数据的普通应用，原子化服务不可用。')],
  ['setOrientation', conditions('需要 UITest RPC 和支持旋转的前台页面。用例结束前请恢复原方向。')],
  ['addMedia', conditions('需要 HDC 文件传输和 mediatool。一次最多 32 个文件、合计 128 MiB，导入后文件会留在图库。')],
  ['startRecording', recording], ['stopRecording', recording],
  ['installApp', { kind: '语法限制', detail: '当前 Maestro 语法没有 installApp。请使用测试前准备 HAP 的入口或 harmonyos-prepare-app。' }],
  ['setLocation', location], ['travel', location],
  ['clearKeychain', unsupported('鸿蒙驱动没有清除钥匙串的等价操作。clearState 会清除应用数据，不能替代。')],
  ['setAirplaneMode', airplane], ['toggleAirplaneMode', airplane],
  ['assertDarkMode', theme], ['assertLightMode', theme], ['setDarkMode', theme], ['toggleDarkMode', theme],
]);

export const commandHelp = (name: string): Help | undefined => notes.get(name);

export function launchOption(name: string): string | undefined {
  if (name === 'permissions') return 'setPermissions';
  if (name === 'clearState' || name === 'clearKeychain') return name;
}

function locate(node: unknown, offset: number, name?: string): LocatedHelp | undefined {
  if (!isScalar(node) || typeof node.value !== 'string' || !node.range ||
      offset < node.range[0] || offset >= node.range[1]) return;
  const info = notes.get(name ?? node.value);
  if (info) return { ...info, start: node.range[0], end: node.range[1] };
}

function steps(node: unknown, offset: number, depth = 0): LocatedHelp | undefined {
  if (!isSeq(node) || depth > 48) return;
  for (const child of node.items) {
    const direct = locate(child, offset);
    if (direct) return direct;
    if (!isMap(child)) continue;
    for (const { key, value } of child.items) {
      const note = locate(key, offset);
      if (note) return note;
      if (!isScalar(key) || !isMap(value)) continue;
      if (key.value === 'launchApp') {
        for (const arg of value.items) {
          const name = isScalar(arg.key) && typeof arg.key.value === 'string' && launchOption(arg.key.value);
          const help = name && locate(arg.key, offset, name);
          if (help) return help;
        }
      } else if (key.value === 'runFlow' || key.value === 'retry' || key.value === 'repeat') {
        const inner = steps(value.get('commands', true), offset, depth + 1);
        if (inner) return inner;
      }
    }
  }
}

export function helpAt(source: string, offset: number): LocatedHelp | undefined {
  if (offset < 0 || offset >= source.length || source.length > 1024 * 1024) return;
  const docs = parseAllDocuments(source, { prettyErrors: false });
  if (docs.length !== 2 || docs.some(doc => doc.errors.length)) return;
  const header = docs[0].contents;
  if (!isMap(header) || !header.has('appId')) return;
  return steps(docs[1].contents, offset) ?? steps(header.get('onFlowStart', true), offset)
    ?? steps(header.get('onFlowComplete', true), offset);
}
