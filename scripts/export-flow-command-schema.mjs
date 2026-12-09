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
const schema = JSON.parse(execFileSync(java, ['--class-path', path.join(cli, 'lib', '*'),
  path.join(root, 'scripts/ci/ExportFlowCommandSchema.java')], { encoding: 'utf8' }));
if (schema.version !== 1) throw new Error(`Unsupported Maestro FlowCommandSchema version ${schema.version}.`);

const asset = path.join(root, 'packages/vscode/src/flow-command-schema.json');
const contents = JSON.stringify({ upstreamCommit: lock.commit, ...schema }, null, 2) + '\n';
if (values.check) {
  if (readFileSync(asset, 'utf8').replaceAll('\r\n', '\n') !== contents) {
    throw new Error('The VS Code completion schema is out of date. Run node scripts/export-flow-command-schema.mjs with the rebuilt CLI.');
  }
} else {
  writeFileSync(asset, contents);
}
console.log(`${schema.commands.length} Maestro commands from ${lock.commit} ${values.check ? 'verified' : 'exported'}.`);
