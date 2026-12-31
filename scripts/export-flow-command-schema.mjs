import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { 'cli-directory': { type: 'string' }, check: { type: 'boolean' } } });
const root = fileURLToPath(new URL('..', import.meta.url));
const lock = JSON.parse(readFileSync(path.join(root, 'upstream.lock.json'), 'utf8'));
const upstream = path.join(root, lock.checkoutPath);
const head = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (head !== lock.commit) throw new Error('Prepare the Maestro checkout pinned in upstream.lock.json first.');

const cli = path.resolve(values['cli-directory'] ?? path.join(upstream, 'maestro-cli/build/install/maestro'));
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
const {schema, harmonyos} = JSON.parse(execFileSync(java, ['--class-path', path.join(cli, 'lib', '*'),
  path.join(root, 'scripts/ci/ExportFlowCommandSchema.java')], { encoding: 'utf8' }));
if (schema.version !== 1) throw new Error(`Unsupported Maestro FlowCommandSchema version ${schema.version}.`);

const names = schema.commands.map(c => c.name).sort();
const keys = schema.commands.find(c => c.name === 'pressKey').shorthand.values;
if (JSON.stringify(names) !== JSON.stringify(Object.keys(harmonyos.commands).sort()) ||
    harmonyos.pressKeys.some(key => !keys.includes(key)) ||
    harmonyos.recorder.some(name => harmonyos.commands[name] !== 'supported')) {
  throw new Error('HarmonyOS command declarations do not match the pinned Maestro schema.');
}
const permission = harmonyos.permission;
if (!permission || typeof permission.namePattern !== 'string' || !permission.namePattern ||
    !Array.isArray(permission.values) || !permission.values.length ||
    permission.values.some(value => typeof value !== 'string' || !value.trim()) ||
    new Set(permission.values).size !== permission.values.length) {
  throw new Error('Rebuild the matching CLI to export the permission name rule and choices.');
}
// Validate that the JVM expression is consumable by the packaged JavaScript editor.
const permissionName = new RegExp('^(?:' + permission.namePattern + ')$');
if (!permissionName.test('ohos.permission.CAMERA') || permissionName.test('android.permission.CAMERA') ||
    permissionName.test('ohosXpermissionXCAMERA')) throw new Error('Review the permission rule for editor completion.');
// Keep the public matrix and the editor on the same catalog. Only replace the delimited block.
const groups = new Map([
  ['supported', '驱动或断言直接支持'],
  ['orchestrated', '由 Maestro 编排或转换'],
  ['experimental', '需要设备、签名或工具条件'],
  ['external', '依赖外部服务'],
  ['unsupported', '鸿蒙驱动暂不支持'],
]);
const format = list => list.map(item => '`' + item + '`').join('、');
const start = '<!-- harmonyos-command-matrix:start -->', end = '<!-- harmonyos-command-matrix:end -->';
const doc = path.join(root, 'docs', 'flow-check.md');
const current = readFileSync(doc, 'utf8').replaceAll('\r\n', '\n');
const first = current.indexOf(start), last = current.indexOf(end);
if (first === -1 || last <= first || current.lastIndexOf(start) !== first || current.lastIndexOf(end) !== last ||
    names.some(name => !groups.has(harmonyos.commands[name])) || new Set(names).size !== names.length ||
    new Set(harmonyos.pressKeys).size !== harmonyos.pressKeys.length ||
    new Set(harmonyos.recorder).size !== harmonyos.recorder.length) {
  throw new Error('Check the command classifications and the two matrix markers in docs/flow-check.md.');
}
const matrix = [
  start,
  `当前锁定的 Maestro Schema 声明了 **${names.length} 个命令名**，包含简写和流程编排命令。`,
  '',
  '| 执行方式 | 数量 | 命令 |',
  '|---|---:|---|',
  ...Array.from(groups, ([state, title]) => {
    const commands = names.filter(name => harmonyos.commands[name] === state);
    return `| ${title} | ${commands.length} | ${format(commands)} |`;
  }),
  '',
  `- \`pressKey\` 已映射 ${harmonyos.pressKeys.length} 个按键，分别为 ${format(harmonyos.pressKeys)}。`,
  `- 编辑器桥接的 \`action\` 接口接受 ${format(harmonyos.recorder)}。手写 Flow 的范围更广。`,
  end,
].join('\n');
const updated = current.slice(0, first) + matrix + current.slice(last + end.length);
if (values.check && current !== updated) throw new Error('Regenerate the HarmonyOS command matrix in docs/flow-check.md.');

for (const [file, data] of [['flow-command-schema.json', schema], ['harmonyos-command-support.json', harmonyos]]) {
  const asset = path.join(root, 'packages/vscode/src', file);
  const contents = JSON.stringify({ upstreamCommit: lock.commit, ...data }, null, 2) + '\n';
  if (values.check) {
    if (readFileSync(asset, 'utf8').replaceAll('\r\n', '\n') !== contents) {
      throw new Error(`${file} is out of date. Run node scripts/export-flow-command-schema.mjs with the rebuilt CLI.`);
    }
  } else {
    writeFileSync(asset, contents);
  }
}
if (!values.check && current !== updated) writeFileSync(doc, updated, 'utf8');
console.log(`${schema.commands.length} Maestro commands from ${lock.commit} ${values.check ? 'verified' : 'exported'}.`);
