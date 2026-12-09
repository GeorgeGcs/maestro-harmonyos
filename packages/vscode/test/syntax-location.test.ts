import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import { syntaxLocation, syntaxSummary } from '../src/syntax-location';
import { matchesDocumentPath } from '../src/file-path';

const cwd = process.platform === 'win32' ? 'D:\\work' : '/work';
const file = path.join(cwd, 'flows', 'main.yaml');

test('parses "at" location with line and column', async () => {
  const output = `Unknown command at ${file}:3:5`;
  assert.deepEqual(await syntaxLocation(output, file, cwd), { line: 2, column: 4, message: 'Unknown command' });
});

test('appends CLI detail lines to the message', async () => {
  const output = `Failed to parse file: ${file}:3\nCould not parse command: runFlow\nfile is required`;
  const issue = await syntaxLocation(output, file, cwd);
  assert.equal(issue?.line, 2);
  assert.equal(issue?.message, 'Failed to parse file: Could not parse command: runFlow file is required');
});

test('keeps message unchanged without detail lines', async () => {
  const output = `Failed to parse file: ${file}:7`;
  assert.equal((await syntaxLocation(output, file, cwd))?.message, 'Failed to parse file');
});

test('accepts the synthetic syntax-checker root', async () => {
  const root = path.parse(cwd).root;
  const output = `Invalid argument at ${path.join(root, 'syntax-checker')}:2:1`;
  assert.equal((await syntaxLocation(output, file, cwd))?.line, 1);
});

test('rejects locations pointing at other files', async () => {
  const output = `Unknown command at ${path.join(cwd, 'other.yaml')}:3:5`;
  assert.equal(await syntaxLocation(output, file, cwd), undefined);
});

test('strips ANSI sequences before matching', async () => {
  const output = `[31mFailed to parse file: ${file}:4[0m`;
  assert.equal((await syntaxLocation(output, file, cwd))?.line, 3);
});

test('CLI diagnostics and live step matching recognize the editor file under a directory alias', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-editor-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const original = path.join(root, 'source'), alias = path.join(root, 'opened');
  await fs.mkdir(original);
  await fs.symlink(original, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const editor = path.join(alias, 'flow.yaml'), other = path.join(original, 'other.yaml');
  const snapshot = path.join(root, 'snapshot.yaml');
  for (const name of [editor, other, snapshot]) await fs.writeFile(name, '- bad');
  const source = await fs.realpath(editor);
  const error = `Failed to parse file: ${source}:4`;
  assert.equal((await syntaxLocation(error, editor, root))?.line, 3);
  assert.equal(await syntaxLocation(error, other, root), undefined);
  assert.ok(await matchesDocumentPath(editor, source, snapshot));
  assert.ok(await matchesDocumentPath(snapshot, source, snapshot));
  assert.equal(await matchesDocumentPath(other, source, snapshot), false);
});

test('syntaxSummary joins the first meaningful lines', () => {
  assert.equal(syntaxSummary('\n Failed to parse file  \n reason here \nextra'), 'Failed to parse file reason here');
});

test('syntaxSummary falls back on empty output', () => {
  assert.equal(syntaxSummary('  \n '), 'Maestro 语法检查未通过');
});
