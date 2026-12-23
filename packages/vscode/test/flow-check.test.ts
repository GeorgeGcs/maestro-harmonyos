import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { parseFlowCheck, parseSyntaxJson, unsupported } from '../src/flow-check';
import { checkFlowSyntax } from '../src/launcher';

const root = path.resolve(os.tmpdir(), 'maestro tests');
const file = path.join(root, '目录 🚦', 'main.yaml');
const child = path.join(root, 'shared', 'child.yml');
const report = { protocol: 'maestro.harmonyos.flow-check', schemaVersion: 1, status: 'passed', diagnostics: [], assets: [] };
const warning = { severity: 'warning', code: 'DYNAMIC_REFERENCE', file, line: 4, column: 3, message: 'Checked at runtime' };
const issue = { severity: 'error', code: 'MISSING_SCREENSHOT', file: child, line: 10, column: 5, message: 'File missing' };
function result(document: unknown, code: number) {
  const stdout = typeof document === 'string' ? document : JSON.stringify(document);
  return { code, stdout, output: stdout };
}

test('verified offline checks preserve multi-file positions, assets and non-blocking warnings', () => {
  const assets = [{ kind: 'media', path: path.join(root, 'a.mp4') }, { kind: 'screenshot', path: path.join(root, 'b.png') }];
  const passed = parseFlowCheck(result({ ...report, assets }, 0));
  assert.deepEqual(passed.assets, assets);
  const deferred = parseFlowCheck(result({ ...report, status: 'deferred', diagnostics: [warning] }, 0));
  assert.deepEqual(deferred.diagnostics, [warning]);
  const blocked = parseFlowCheck(result({ ...report, status: 'blocked', diagnostics: [warning, issue] }, 1));
  assert.deepEqual(blocked.diagnostics, [warning, issue]);
});

test('malformed or inconsistent reports never become a pass or a syntax diagnostic', () => {
  for (const update of [{ protocol: 'another' }, { schemaVersion: 2 }, { status: 'unknown' }, { status: 'blocked' },
    { diagnostics: [issue] }, { diagnostics: [warning] }, { status: 'deferred' }, { unexpected: 42 },
    { assets: Array(2).fill({ kind: 'screenshot', path: path.join(root, 'a.png') }) },
    { assets: [{ kind: 'screenshot', path: 'relative.png' }] }]) {
    assert.throws(() => parseFlowCheck(result({ ...report, ...update }, 0)));
  }
  for (const field of [{ file: 'relative.yaml' }, { column: -1 }, { line: 0 }, { column: null }, { line: null },
    { severity: 'info' }, { unexpected: 42 }]) {
    assert.throws(() => parseFlowCheck(result({ ...report, status: 'deferred', diagnostics: [{ ...warning, ...field }] }, 0)));
  }
  for (const code of [1, 2, 127]) assert.throws(() => parseFlowCheck(result(report, code)));
  assert.throws(() => parseFlowCheck(result({ ...report, status: 'error', diagnostics: [{ ...issue, message: 'I/O failure' }] }, 2)), /I\/O failure/);
  assert.throws(() => parseFlowCheck(result('OK', 0)), /未返回有效结果/);
});

test('2.13 and 2.14 JSON includes findings from referenced paths relative to the CLI working directory', () => {
  const finding = { line: 4, column: 6, endLine: 4, endColumn: 15, code: 'unknown-command', title: 'Invalid Command',
    message: 'unknownMaestroCommand', accepted: [], suggestions: [], docs: null };
  const input = { path: file, error: null, referenced: false, affectedBy: ['shared/child.yml'], findings: [] };
  const referenced = { path: 'shared/child.yml', error: null, referenced: true, findings: [finding, { ...finding, line: 9 }] };
  const summary = { files: 1, filesWithErrors: 1, errors: 2, filesNotRead: 0 };
  const doc = { files: [input, referenced], summary };
  const checked = parseSyntaxJson(result(JSON.stringify(doc, null, 2), 1), root);
  assert.equal(checked.syntaxOnly, true);
  assert.deepEqual(checked.diagnostics.map(item => [item.file, item.line, item.column]), [[child, 4, 6], [child, 9, 6]]);
  assert.match(checked.diagnostics[0].message, /unknownMaestroCommand/);
  assert.equal(parseSyntaxJson(result({ files: [{ ...input, affectedBy: [] }], summary: { ...summary, errors: 0, filesWithErrors: 0 } }, 0), root).status, 'passed');
  assert.throws(() => parseSyntaxJson(result(doc, 0), root));
  assert.throws(() => parseSyntaxJson(result({ ...doc, files: [input, { ...referenced, error: 'internal error' }] }, 2), root), /internal error/);
  assert.throws(() => parseSyntaxJson(result({ ...doc, summary: { ...summary, filesNotRead: 1 } }, 2), root));
});

test('an unsupported command is the only reason to invoke check-syntax', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-check-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.mkdir(path.join(directory, 'lib'));
  await fs.writeFile(path.join(directory, 'lib', 'maestro-cli.jar'), '');
  const flow = path.join(directory, '-flow.yaml');
  await fs.writeFile(flow, 'appId: demo\n---\n- back\n');
  const settings = { cliDirectory: directory, javaPath: process.execPath, hdcPath: '' };
  const check = (input = flow) => checkFlowSyntax(directory, settings, input);
  const commands: string[][] = [];
  let error: Error | null = null, stdout = '', stderr = '';
  t.mock.method(require('node:child_process'), 'execFile', (_executable: string, args: string[], _options: unknown,
    done: (error: Error | null, stdout: string, stderr: string) => void) => {
    const command = args.slice(args.indexOf('harmonyos') + 1);
    commands.push(command);
    if (command[0] === 'check-syntax') return done(null, JSON.stringify({ files: [{ path: flow, error: null, findings: [] }],
      summary: { files: 1, filesWithErrors: 0, errors: 0, filesNotRead: 0 } }), '');
    done(error, stdout, stderr);
  });
  for (const [message, code, killed] of [
    ['timeout', 2, true], ['crash', 1, false], ['bad CLI', 2, false], ['bad arguments', 2, false],
  ] as const) {
    error = Object.assign(new Error(message), { code, killed });
    stderr = message === 'bad arguments' ? "Unknown option: '--format'" : message;
    await assert.rejects(check());
  }
  error = null;
  stdout = 'unparseable';
  await assert.rejects(check());
  stdout = JSON.stringify(report);
  stderr = '';
  assert.equal((await check(directory)).status, 'passed');
  assert.deepEqual(commands.at(-1), ['harmonyos-check', '--format', 'json', '--', directory]);
  assert.ok(commands.every(command => command[0] === 'harmonyos-check'));
  stdout = '';
  const banner = 'NOTE: Picked up JDK_JAVA_OPTIONS: hidden-value\r\nPicked up JAVA_TOOL_OPTIONS: hidden-value\nPicked up _JAVA_OPTIONS: hidden-value\r\n';
  const unknown = "Unmatched arguments from index 2: 'harmonyos-check', '--format', 'json', 'flow.yaml'";
  error = Object.assign(new Error('Command failed\n' + banner), { code: 2, killed: true });
  stderr = banner + unknown;
  await assert.rejects(check(), error => error instanceof Error && error.message.includes('超时') && !error.message.includes('hidden-value'));
  error = Object.assign(new Error('usage'), { code: 2 });
  for (const prefix of ['JVM startup failed', 'Picked up OTHER: broken', 'WARNING: Picked up JAVA_TOOL_OPTIONS: broken']) {
    stderr = banner + prefix + '\n' + unknown;
    await assert.rejects(check(), error => error instanceof Error && error.message.includes(prefix) && !error.message.includes('hidden-value'));
    assert.equal(commands.at(-1)?.[0], 'harmonyos-check');
  }
  stderr = banner + unknown;
  assert.equal((await check()).syntaxOnly, true);
  assert.deepEqual(commands.at(-1), ['check-syntax', '--format', 'json', '--', flow]);
  assert.equal(unsupported(result('Fatal error\n' + unknown, 2), 'harmonyos-check'), false);
  assert.equal(unsupported(result(unknown, 1), 'harmonyos-check'), false);
});
