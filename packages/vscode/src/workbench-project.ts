import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathKey } from './file-path';
import { collectFlowFiles } from './flow-dependencies';
import { boundedRead, replayFileHash } from './replay-evidence';

const yaml = /\.ya?ml$/i;
const skip = new Set(['node_modules', 'artifacts', 'dist', 'build', 'out', 'target', 'vendor']);
const namePart = /^(?!\.{1,2}$)(?!.*[. ]$)(?!(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))[^/\\\x00-\x1f:<>|?*]+$/i;
const inputLimit = 4 * 1024 * 1024;
const scanLimit = 12000;
const maxEntries = 600;
const maxDepth = 12;

export function outputName(input: unknown): string {
  if (typeof input !== 'string' || input.length > 90 || !input.trim() || input.trim() !== input ||
      !namePart.test(input) || input.startsWith('.') || !yaml.test(input)) {
    throw new Error('请填写项目根目录下的新文件名，例如 smoke.yaml。');
  }
  return input;
}

/** The operator trusts this directory at startup. The tab may select only entries in the last inventory. */
export class WorkbenchProject {
  private listed = new Set<string>();
  private constructor(readonly root: string) {}

  static async open(root: string) {
    if (!root.trim() || /^[\\/]{2}/.test(root)) throw new Error('请指定可信的本机项目目录。');
    const real = await fs.realpath(path.resolve(root));
    if (real === path.parse(real).root || !((await fs.stat(real)).isDirectory()) || /^[\\/]{2}/.test(real)) {
      throw new Error('请选择具体项目文件夹。');
    }
    return new WorkbenchProject(real);
  }

  async inventory() {
    const entries: string[] = [];
    let visited = 0, truncated = false;
    const walk = async (dir: string, depth: number) => {
      for await (const item of await fs.opendir(dir)) {
        if (++visited > scanLimit || entries.length >= maxEntries) { truncated = true; return; }
        if (item.isSymbolicLink() || !namePart.test(item.name) || item.name.startsWith('.') && item.name !== '.maestro') continue;
        const file = path.join(dir, item.name);
        if (item.isFile() && yaml.test(item.name)) entries.push(path.relative(this.root, file).split(path.sep).join('/'));
        if (item.isDirectory() && !skip.has(item.name.toLowerCase())) {
          if (depth === maxDepth) truncated = true;
          else await walk(file, depth + 1);
        }
      }
    };
    await walk(this.root, 0);
    entries.sort((a, b) => a.localeCompare(b, 'zh-CN'));
    this.listed = new Set(entries);
    return { files: entries, truncated };
  }

  async ensureArtifacts() {
    let dir = this.root;
    for (const part of ['artifacts','recorder']) {
      dir = path.join(dir, part);
      await fs.mkdir(dir).catch(error => { if (error.code !== 'EEXIST') throw error; });
      if (!(await fs.lstat(dir)).isDirectory() || path.relative(dir, await fs.realpath(dir))) {
        throw new Error('请使用项目内的实际目录保存运行结果，不能使用链接。');
      }
    }
  }

  async save(name: unknown, draft: string) {
    const file = outputName(name);
    if (!draft || Buffer.byteLength(draft) > inputLimit) throw new Error('录制内容为空或超过 4 MiB。');
    try {
      await fs.writeFile(path.join(this.root, file), draft, { flag: 'wx', flush: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('同名文件已存在，请换个文件名。');
      throw error;
    }
    return file;
  }

  private async read(file: string) {
    const rel = path.relative(this.root, file);
    const parts = rel.split(path.sep);
    if (!rel || path.isAbsolute(rel) || parts.some(part => !namePart.test(part)) || !/\.(?:ya?ml|js)$/i.test(file)) {
      throw new Error('Flow 或脚本不在当前项目内。');
    }
    let next = this.root;
    for (const part of parts) {
      next = path.join(next, part);
      const item = await fs.lstat(next);
      if (item.isSymbolicLink() || (next === file ? !item.isFile() : !item.isDirectory())) {
        throw new Error('不能通过链接读取 Flow 或脚本。');
      }
    }
    if (path.relative(file, await fs.realpath(file))) throw new Error('输入文件不在项目内。');
    return boundedRead(file, inputLimit);
  }

  async inputs(name: unknown, forSyntaxCheck = false) {
    if (typeof name !== 'string' || !this.listed.has(name)) throw new Error('请从当前项目选择一个 Flow。');
    const flowPath = path.join(this.root, name);
    const hashes = new Map<string, string>();
    const checked = new Map<string, string>();
    let bytes = 0;
    const remember = async (file: string) => {
      const content = await this.read(file);
      bytes += content.byteLength;
      if (bytes > 16 * inputLimit) throw new Error('入口及依赖文件合计超过 64 MiB。');
      hashes.set(file, replayFileHash(content));
      const text = content.toString('utf8');
      if (forSyntaxCheck && yaml.test(file) && content.byteLength <= 1024 * 1024) {
        checked.set(pathKey(file), text);
      }
      return text;
    };
    const scan = await collectFlowFiles([flowPath], remember);
    // An invalid document still needs the CLI's exact line/column diagnostics.
    if (!scan.complete && !(forSyntaxCheck && scan.issue?.reason === 'parse')) throw new Error(scan.issue?.reason === 'parse' ? 'YAML 无法解析，请先检查语法。' :
      '无法确认全部依赖，请使用静态路径并缩小项目范围。');
    if (scan.files.length > 200) throw new Error('单次运行最多核对 200 个文件。');
    for (const file of scan.files) if (!hashes.has(file)) await remember(file);
    return { flowPath, checkedSource: (file: string) => checked.get(pathKey(file)), verify: async (signal?: AbortSignal) => {
      for (const [file, digest] of hashes) {
        signal?.throwIfAborted();
        if (replayFileHash(await this.read(file)) !== digest) throw new Error('Flow 或依赖已修改，请重新运行。');
      }
    }};
  }
}
