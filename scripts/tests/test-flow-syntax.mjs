import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import syntax from '../flow-syntax.cjs';
import { renderJUnit, checkFlows } from '../check-flow-syntax.mjs';

const root = process.cwd();
const entries = ['a.yaml', '目录/b.yml', 'c.yaml'];
const input = name => ({ path: name, error: null, referenced: false, affectedBy: [], findings: [] });
const issue = { line: 4, column: 5, code: 'unknown-property', title: 'Unknown Property', message: 'txet <&> "test"\u0007' };
function fixture() {
  const files = entries.map(input);
  const child = { path: 'shared/x&y.yaml', error: null, referenced: true, findings: [issue] };
  files[0].affectedBy.push(child.path);
  files[1].affectedBy.push(child.path);
  files.push(child);
  return { files, summary: { files: 3, filesWithErrors: 2, errors: 1, filesNotRead: 0 } };
}
const decode = (value, code = 1, inputs = entries) => syntax.decodeSyntax({ stdout: JSON.stringify(value), code }, root, inputs);

test('a broken child maps to two parents without an extra JUnit case or duplicate finding', () => {
  const result = decode(fixture());
  assert.equal(result.entries[0].diagnostics[0], result.entries[1].diagnostics[0]);
  assert.deepEqual(result.entries[2].diagnostics, []);
  const xml = renderJUnit(root, result);
  assert.match(xml, /tests="3" failures="2" errors="0"/);
  assert.equal(xml.match(/<testcase /g).length, 3);
  assert.equal(xml.match(/<failure /g).length, 2);
  assert.match(xml, /shared\/x&amp;y.yaml:4:5/);
  assert.match(xml, /txet &lt;&amp;&gt; &quot;test&quot;/);
  assert.doesNotMatch(xml, /\x07/);
});

test('a child explicitly supplied as an entry is counted, not reported twice', () => {
  const doc = fixture(), child = doc.files.pop();
  doc.files[2] = { ...input(child.path), findings: [issue] };
  doc.summary.filesWithErrors = 3;
  const result = decode(doc, 1, doc.files.map(item => item.path));
  assert.equal(result.entries[2].diagnostics.length, 1);
  assert.equal(result.summary.errors, 1);
});

test('an unreadable input is a JUnit error even when other entries have syntax failures', () => {
  const doc = fixture();
  doc.files[2].error = 'file does not exist';
  doc.summary.filesNotRead = 1;
  const xml = renderJUnit(root, decode(doc, 2));
  assert.match(xml, /tests="3" failures="2" errors="1"/);
  assert.match(xml, /<error type="Maestro.Input" message="file does not exist"/);
  assert.throws(() => decode(doc, 1));
});

test('truncation, inconsistent summaries, duplicate paths and unowned errors cannot pass as complete checks', () => {
  for (const update of [
    doc => doc.files.pop(), doc => doc.files[0].path = './c.yaml', doc => doc.files[1].path = 'unexpected.yml',
    doc => doc.files[0].affectedBy.push('no.yaml'), doc => doc.files[0].affectedBy.push('a.yaml'),
    doc => doc.files[0].affectedBy.push(doc.files[3].path), doc => doc.files[0].affectedBy.push('c.yaml'),
    doc => doc.files[1].referenced = true, doc => delete doc.files[1].affectedBy,
    doc => doc.files[3].findings[0] = { ...issue, line: 0 }, doc => doc.files[0].error = 'broken',
    doc => doc.files.push({ ...doc.files[3], path: 'orphan.yml' }), doc => doc.summary.errors++,
    doc => doc.summary.files--, doc => doc.summary.filesWithErrors--, doc => doc.summary.filesNotRead++,
  ]) {
    const doc = fixture();
    update(doc);
    assert.throws(() => decode(doc), /不完整/, String(update));
  }
  assert.throws(() => decode(fixture(), 0));
  assert.throws(() => decode(fixture(), 2));
  assert.throws(() => syntax.decodeSyntax({ stdout: '{"files":', code: 0 }, root, entries));
  assert.throws(() => syntax.decodeSyntax({ stdout: 'OK', code: 0 }, root, entries));
});

test('input paths are deduplicated, missing YAML is retained and selection limits are explicit', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'maestro-syntax-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'in test.yaml');
  await writeFile(file, '');
  assert.deepEqual(await syntax.syntaxInputs(directory, [file, './in test.yaml', 'missing.yml']),
    [file, path.join(directory, 'missing.yml')]);
  await assert.rejects(checkFlows([]));
  await assert.rejects(syntax.syntaxInputs(directory, ['file.js']));
  await assert.rejects(syntax.syntaxInputs(directory, ['a\nb.yml']));
  await assert.rejects(syntax.syntaxInputs(directory, Array.from({ length: 201 }, (_, n) => n + '.yml')), /200/);
});

test('batch launcher uses one argument per path, suppresses option banners and honours cancellation', async () => {
  const files = entries.map(input);
  const report = { files, summary: { files: 3, filesWithErrors: 0, errors: 0, filesNotRead: 0 } };
  const launch = script => ({ executable: process.execPath, args: ['-e', script, '--'], cwd: root, env: process.env });
  const script = `require('node:assert/strict').deepEqual(process.argv.slice(1), ${JSON.stringify(['check-syntax', '--format', 'json', '--', ...entries])});
    console.log(${JSON.stringify(JSON.stringify(report))})`;
  assert.equal((await syntax.runSyntaxBatch(launch(script), entries)).code, 0);
  await assert.rejects(syntax.runSyntaxBatch(launch('console.error("secret");console.log("OK")'), entries),
    error => /2.14/.test(error.message) && !error.message.includes('secret'));
  await assert.rejects(syntax.runSyntaxBatch(launch('console.log("x".repeat(9*1024*1024))'), entries), /8 MiB/);
  const abort = new AbortController();
  const check = syntax.runSyntaxBatch(launch('setTimeout(()=>{}, 30000)'), entries, abort.signal);
  abort.abort();
  await assert.rejects(check, error => error.name === 'AbortError');
});
