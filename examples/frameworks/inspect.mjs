import { open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

// Only sample labels and aggregate counts may leave this process. Do not print a
// layout, arbitrary app text, the bundle, a device ID or a source file path.
const common = {
  ids: ['counter.add', 'counter.value', 'counter.language'],
  labels: ['计数 0', '计数 1', '计数 2', '增加一次', 'Add once', '切换文案'],
};
const rows = { ids: ['row.A', 'row.B', 'rows.last'], labels: ['交换顺序', '选择', '已选 A', '已选 B'] };
const buttons = { ids: ['testButton', 'disabledExample', 'loadingExample'], labels: ['切换可用性', '提交', '禁用示例', '加载示例'] };
const controls = {
  flutter: { ids: ['counter.keyOnly'], labels: ['加一'] },
  rnoh: { ids: [...rows.ids, 'counter.nativeFallback'], labels: [...rows.labels, '语义计数', '操作说明'] },
  'uni-app': {
    ids: [...buttons.ids, 'counter.toggle', 'counter.detail', 'detail.count', 'detail.code', 'detail.echo', 'detail.back'],
    labels: [...buttons.labels, '填写编号', '上页计数 1', '输入测试编号', '当前编号 Sample42', '回到计数器'],
  },
  kuikly: { ids: [], labels: [] },
  taro: { ids: [], labels: [] },
  canvas: { ids: ['canvas.add', 'canvas.count'], labels: ['仅绘制的按钮', '自绘增加一次'] },
  'uni-app-x': {
    ids: [...buttons.ids, 'counter.toggle', 'reference', 'confirmNote', 'savedNote'],
    labels: [...buttons.labels, '填写备注', '保存备注', '已保存 无', '已保存 Maestro22'],
  },
  reference: { ids: [...rows.ids, 'counter.disabled', 'testButton'], labels: [...rows.labels, '提交', '语义计数'] },
};
const own = (o, k) => Object.hasOwn(o, k);
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fields = ['id', 'key', 'text', 'hint', 'accessibilityText', 'error', 'description'];
const count = (nodes, f) => nodes.reduce((total, n) => total + Number(f(n)), 0);
const maxBytes = 8 * 1024 * 1024;

function appNodes(tree, bundle) {
  const pending = (Array.isArray(tree) ? tree : [tree]).map(node => ({ node }));
  const nodes = [];
  let visited = 0;
  while (pending.length) {
    const { node, owner } = pending.pop();
    if (++visited > 50000 || !obj(node) || !obj(node.attributes) ||
        (node.children != null && !Array.isArray(node.children))) throw new Error('需要 UITest dumpLayout 导出的控件树。');
    const a = node.attributes;
    const app = a.bundleName || owner;
    if (app === bundle) nodes.push(a);
    for (const child of node.children ?? []) pending.push({ node: child, owner: app });
  }
  if (!nodes.length) throw new Error('布局中没有标明目标包名的窗口。请核对前台应用和布局文件。');
  return nodes;
}

// Exact field observations only. Matching a Flow also requires the full tree and
// Maestro regex, visibility and ancestor checks, performed separately by the CLI.
export function inspectLayout(tree, bundle, sample) {
  if (!own(controls, sample) || typeof bundle !== 'string' || !/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(bundle)) {
    throw new Error('请指定样例和有效的 bundleName。');
  }
  const nodes = appNodes(tree, bundle);
  const probes = controls[sample];
  return {
    nodes: nodes.length,
    fields: Object.fromEntries(fields.map(key => [key, {
      present: count(nodes, n => own(n, key)),
      populated: count(nodes, n => typeof n[key] === 'string' && !!n[key].trim()),
    }])),
    ids: Object.fromEntries([...common.ids, ...probes.ids].map(id => {
      const hits = nodes.filter(n => (n.id || n.key) === id);
      return [id, {
        id: count(nodes, n => n.id === id), key: count(nodes, n => n.key === id),
        nodes: hits.length, disabled: count(hits, n => n.enabled === false || n.enabled === 'false'),
      }];
    })),
    labels: Object.fromEntries([...common.labels, ...probes.labels].map(value => [value,
      Object.fromEntries(['text', 'hint', 'accessibilityText'].map(key => [key, count(nodes, n => n[key] === value)])),
    ])),
  };
}

async function readLayout(file) {
  let handle;
  try {
    handle = await open(file, 'r');
    const info = await handle.stat();
    if (!info.isFile() || !info.size || info.size > maxBytes) throw new Error();
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Error();
      offset += bytesRead;
    }
    if ((await handle.stat()).size !== info.size) throw new Error();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw new Error('布局不可读。请提供完整的 UTF-8 JSON 文件，最大 8 MiB。');
  } finally {
    await handle?.close();
  }
}

const usage = 'node examples/frameworks/inspect.mjs --sample flutter|rnoh|uni-app|uni-app-x|kuikly|taro|canvas|reference --bundle <bundleName> --layout <before.json> [--after <after.json>]';
async function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: {
      sample: {type:'string'}, bundle: {type:'string'}, layout: {type:'string'}, after: {type:'string'}, help: {type:'boolean'},
    } }));
  } catch { throw new Error(usage); }
  if (values.help) return console.log(usage);
  if (!values.layout || !values.sample || !values.bundle || values.after === '') throw new Error(usage);
  const report = { sample: values.sample, before: inspectLayout(await readLayout(values.layout), values.bundle, values.sample) };
  if (values.after) report.after = inspectLayout(await readLayout(values.after), values.bundle, values.sample);
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
