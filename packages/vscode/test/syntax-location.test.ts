import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { syntaxLocation, syntaxSummary } from '../src/syntax-location';

const cwd = process.platform === 'win32' ? 'D:\\work' : '/work';
const file = path.join(cwd, 'flows', 'main.yaml');

test('parses "at" location with line and column', () => {
  const output = `Unknown command at ${file}:3:5`;
  assert.deepEqual(syntaxLocation(output, file, cwd), { line: 2, column: 4, message: 'Unknown command' });
});

test('appends CLI detail lines to the message', () => {
  const output = `Failed to parse file: ${file}:3\nCould not parse command: runFlow\nfile is required`;
  const issue = syntaxLocation(output, file, cwd);
  assert.equal(issue?.line, 2);
  assert.equal(issue?.message, 'Failed to parse file: Could not parse command: runFlow file is required');
});

test('keeps message unchanged without detail lines', () => {
  const output = `Failed to parse file: ${file}:7`;
  assert.equal(syntaxLocation(output, file, cwd)?.message, 'Failed to parse file');
});

test('accepts the synthetic syntax-checker root', () => {
  const root = path.parse(cwd).root;
  const output = `Invalid argument at ${path.join(root, 'syntax-checker')}:2:1`;
  assert.equal(syntaxLocation(output, file, cwd)?.line, 1);
});

test('rejects locations pointing at other files', () => {
  const output = `Unknown command at ${path.join(cwd, 'other.yaml')}:3:5`;
  assert.equal(syntaxLocation(output, file, cwd), undefined);
});

test('strips ANSI sequences before matching', () => {
  const output = `[31mFailed to parse file: ${file}:4[0m`;
  assert.equal(syntaxLocation(output, file, cwd)?.line, 3);
});

test('syntaxSummary joins the first meaningful lines', () => {
  assert.equal(syntaxSummary('\n Failed to parse file  \n reason here \nextra'), 'Failed to parse file reason here');
});

test('syntaxSummary falls back on empty output', () => {
  assert.equal(syntaxSummary('  \n '), 'Maestro 语法检查未通过');
});
