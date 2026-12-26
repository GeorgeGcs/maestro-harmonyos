import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import syntax from './flow-syntax.cjs';
import { isMain } from './is-main.mjs';

const defaultCli = fileURLToPath(new URL('../.upstream/maestro/maestro-cli/build/install/maestro/', import.meta.url));
const usage = 'node scripts/check-flow-syntax.mjs [--cli-dir <installDist>] [--junit <new.xml>] -- <a.yaml> [b.yml ...]';
const escape = text => text.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '\ufffd')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;').replaceAll('\r', '&#13;').replaceAll('\n', '&#10;').replaceAll('\t', '&#9;');
const label = (root, file) => path.relative(root, file).split(path.sep).join('/');
const location = (root, issue) => `${label(root, issue.file)}:${issue.line}:${issue.column} [${issue.code}] ${issue.message}`;

export function renderJUnit(root, { entries, summary }) {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="Maestro.FlowSyntax" tests="${entries.length}" failures="${summary.filesWithErrors}" errors="${summary.filesNotRead}">`];
  // A single child can be referenced by every entry. Bound the repeated detail, not the failure count.
  for (const { file, diagnostics, error } of entries) {
    const name = escape(label(root, file));
    lines.push(`  <testcase classname="Maestro.FlowSyntax" name="${name}" file="${name}">`);
    if (error) lines.push(`    <error type="Maestro.Input" message="${escape(error)}"/>`);
    else if (diagnostics.length) {
      const details = [];
      let remaining = 32768;
      for (const issue of diagnostics) {
        const text = location(root, issue);
        if (text.length > remaining) { details.push(text.slice(0, remaining) + '…'); break; }
        details.push(text);
        remaining -= text.length + 1;
        if (remaining <= 0) break;
      }
      const first = escape(details[0].slice(0, 512));
      lines.push(`    <failure type="Maestro.Syntax" message="${first}">${escape(details.join('\n'))}</failure>`);
    }
    lines.push('  </testcase>');
  }
  return lines.concat('</testsuite>', '').join('\n');
}

export async function checkFlows(argv, root = process.cwd()) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    'cli-dir': { type: 'string' }, junit: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return 0; }
  if (!positionals.length || values.junit === '' || values['cli-dir'] === '') throw new Error(usage);
  const inputs = await syntax.syntaxInputs(root, positionals);
  const lib = path.resolve(root, values['cli-dir'] ?? defaultCli, 'lib');
  if (!(await readdir(lib)).some(name => name.endsWith('.jar'))) throw new Error('CLI 目录没有 JAR，请核对 --cli-dir。');
  const executable = process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
  const report = await syntax.runSyntaxBatch({
    cwd: root, executable, env: process.env, args: ['--enable-native-access=ALL-UNNAMED', '-Dfile.encoding=UTF-8',
      '-classpath', path.join(lib, '*'), 'maestro.cli.AppKt', '--platform', 'harmonyos'],
  }, inputs);
  if (values.junit) {
    const output = path.resolve(root, values.junit);
    if (!/\.xml$/i.test(output)) throw new Error('--junit 需要一个新的 .xml 文件名。');
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, renderJUnit(root, report), { flag: 'wx' });
  }
  const printed = new Set();
  for (const { file, error, diagnostics } of report.entries) {
    if (error) console.error('Input:', JSON.stringify([label(root, file), error]));
    if (diagnostics.length) console.error('Failed:', JSON.stringify(label(root, file)));
    for (const issue of diagnostics) {
      if (printed.has(issue)) continue;
      printed.add(issue);
      console.error('Finding:', JSON.stringify(location(root, issue)));
    }
  }
  const { files, filesWithErrors, errors, filesNotRead } = report.summary;
  console.log(`Flow syntax: ${files} inputs, ${filesWithErrors} failed, ${filesNotRead} unreadable, ${errors} findings.`);
  return report.code;
}

if (isMain(import.meta)) {
  try { process.exitCode = await checkFlows(process.argv.slice(2)); }
  catch (error) { console.error('Flow syntax check aborted:', JSON.stringify(error.message)); process.exitCode = 2; }
}
