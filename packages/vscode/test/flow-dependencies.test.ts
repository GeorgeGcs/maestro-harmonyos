import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { collectFlowFiles, flowReferences as references, parseSuiteInputs, referenceAt } from '../src/flow-dependencies';
import { documentFileKey, pathKey } from '../src/file-path';

const flowReferences = (content: string) => references(content).flows;

test('go to definition uses scalar ranges, nested hooks and static paths inside the same workspace', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-reference-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'workspace'), source = path.join(root, 'flows', 'a.yaml');
  await fs.mkdir(path.dirname(source), { recursive: true });
  const flow = path.join(root, 'login #2.yml'), script = path.join(root, 'prepare.js');
  await fs.writeFile(flow, '');
  await fs.writeFile(script, '');
  await fs.writeFile(path.join(tmp, 'outside.yaml'), '');
  await fs.symlink(tmp, path.join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  const text = 'appId: demo\nonFlowStart:\n  - runScript: {file: ../prepare.js}\n---\n- repeat:\n    commands:\n      - retry:\n          file: "../login #2.yml" # comment';
  const ref = await referenceAt(text, text.indexOf('login'), source, root);
  assert.equal(ref?.file, flow);
  assert.equal(text.slice(ref!.start, ref!.end), '"../login #2.yml"');
  assert.equal((await referenceAt(text, text.indexOf('prepare'), source, root))?.file, script);
  for (const word of ['comment', 'runScript', 'file:', 'onFlowStart']) assert.equal(await referenceAt(text, text.indexOf(word), source, root), undefined);
  for (const step of ['runFlow: ../../outside.yaml', 'runFlow: ../alias/outside.yaml', 'runScript: ../missing.js',
    'runFlow: ${APP}/login.yaml', 'runFlow: ../prepare.js', 'inputText: ../prepare.js', 'runScript: https://example.org/x.js']) {
    const yaml = '- ' + step;
    assert.equal(await referenceAt(yaml, yaml.length - 2, source, root), undefined, yaml);
  }
});

test('scalar runFlow reference', () => {
  assert.deepEqual(flowReferences('- runFlow: child.yaml'), ['child.yaml']);
});

test('block mapping runFlow reference', () => {
  const yaml = '- runFlow:\n    file: child.yaml\n    env:\n      NAME: test';
  assert.deepEqual(flowReferences(yaml), ['child.yaml']);
});

test('inline mapping runFlow reference', () => {
  assert.deepEqual(flowReferences('- runFlow: {file: child.yaml}'), ['child.yaml']);
});

test('quoted and commented scalars are decoded', () => {
  assert.deepEqual(flowReferences('- runFlow: "child.yaml"'), ['child.yaml']);
  assert.deepEqual(flowReferences("- runFlow: 'child.yaml'"), ['child.yaml']);
  assert.deepEqual(flowReferences('- runFlow: child.yaml # login flow'), ['child.yaml']);
  assert.deepEqual(flowReferences('- runFlow: "child.yaml" # login flow'), ['child.yaml']);
  assert.deepEqual(flowReferences("- runFlow: 'child.yaml' # login flow"), ['child.yaml']);
  assert.deepEqual(flowReferences('- runFlow:\n    file: "child #2.yaml" # keep the hash in the filename'), ['child #2.yaml']);
  assert.deepEqual(flowReferences('- retry: {file: "child, #2.yaml"} # inline mapping'), ['child, #2.yaml']);
});

test('retry block file reference', () => {
  const yaml = '- retry:\n    file: retry-login.yaml\n    maxRetries: "3"';
  assert.deepEqual(flowReferences(yaml), ['retry-login.yaml']);
});

test('nested runFlow inside retry commands', () => {
  const yaml = '- retry:\n    commands:\n      - runFlow: child.yaml';
  assert.deepEqual(flowReferences(yaml), ['child.yaml']);
});

test('inline comment after key keeps block detection', () => {
  const yaml = '- runFlow: # pick the child\n    file: child.yaml';
  assert.deepEqual(flowReferences(yaml), ['child.yaml']);
});

test('non-reference content is ignored', () => {
  assert.deepEqual(flowReferences('appId: com.demo\n---\n- back\n- tapOn: submit'), []);
  assert.deepEqual(flowReferences('- retry:\n    maxRetries: "3"\n    commands:\n      - back'), []);
  assert.deepEqual(flowReferences('- inputText: |\n    - runFlow: text.yaml'), []);
});

test('tracks references in Flow hooks and repeat commands', () => {
  const yaml = 'appId: com.demo\nonFlowStart:\n  - runFlow: setup.yaml\n---\n- repeat:\n    times: 2\n    commands:\n      - runFlow: child.yaml';
  assert.deepEqual(flowReferences(yaml), ['setup.yaml', 'child.yaml']);
});

test('collects runScript inputs from child hooks and inline commands without parsing the scripts as YAML', async () => {
  const root = path.resolve('project');
  const main = path.join(root, 'cases', 'main.yaml');
  const child = path.join(root, 'shared', 'child.yaml');
  const sources = new Map([
    [main, '- runFlow: ../shared/child.yaml'],
    [child, 'appId: demo\nonFlowStart:\n  - runScript: setup.js\n---\n- runFlow:\n    commands:\n      - runScript: {file: "../scripts/data #1.js"}'],
  ]);
  const result = await collectFlowFiles([main], async file => {
    assert.ok(sources.has(file), 'Only Flow files may be read as YAML');
    return sources.get(file);
  }, 2);
  assert.equal(result.complete, true);
  assert.deepEqual(result.files, [main, child, path.join(root, 'shared', 'setup.js'), path.join(root, 'scripts', 'data #1.js')]);
});

test('collectFlowFiles expands transitively and survives cycles', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-flow-deps-'));
  try {
    await fs.writeFile(path.join(root, 'main.yaml'), '- runFlow: child.yaml');
    await fs.writeFile(path.join(root, 'child.yaml'), '- runFlow:\n    file: grand.yaml');
    await fs.writeFile(path.join(root, 'grand.yaml'), '- runFlow: main.yaml');
    const result = await collectFlowFiles([path.join(root, 'main.yaml')], file => fs.readFile(file, 'utf8'), 3);
    assert.deepEqual(result.files.map(file => path.basename(file)).sort(), ['child.yaml', 'grand.yaml', 'main.yaml']);
    assert.equal(result.complete, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('collectFlowFiles keeps the missing path but flags an incomplete read', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-flow-deps-'));
  try {
    await fs.writeFile(path.join(root, 'main.yaml'), '- runFlow: missing.yaml');
    const result = await collectFlowFiles([path.join(root, 'main.yaml')], async file => {
      try { return await fs.readFile(file, 'utf8'); } catch { return undefined; }
    });
    assert.equal(result.files.length, 2);
    assert.equal(result.complete, false);
    assert.deepEqual(result.issue, { file: path.join(root, 'missing.yaml'), reason: 'read' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('unresolved expressions and malformed YAML are not a complete scan', async () => {
  const file = path.resolve('case.yaml');
  for (const [input, reason] of [['- runFlow: \"${DYNAMIC}.yaml\"', 'dynamic'], ['- runFlow: [', 'parse']]) {
    const result = await collectFlowFiles([file], async () => input);
    assert.deepEqual(result.issue, { file, reason });
    assert.equal(result.complete, false);
    assert.deepEqual(result.files, [file]);
  }
});

test('retains the 200th child for the save check and reports unread dependencies', async () => {
  const root = path.resolve('flow-fixture');
  const main = path.join(root, 'main.yaml');
  const children = Array.from({ length: 200 }, (_, i) => `child-${i + 1}.yaml`);
  const yaml = children.map(name => `- runFlow: ${name}`).join('\n');
  let scanned = 0;
  const result = await collectFlowFiles([main], async file => {
    scanned++;
    return file === main ? yaml : '- back';
  });
  assert.equal(scanned, 200);
  assert.equal(result.complete, false);
  assert.equal(result.files.length, 201);
  assert.ok(result.files.includes(path.join(root, 'child-200.yaml')));
});

test('suite input manifest accepts selected hidden files and rejects invalid or out-of-suite paths', () => {
  const root = path.resolve('suite');
  const manifest = { schemaVersion: 1, config: path.join(root, 'config.yml'), flows: [path.join(root, '.maestro', 'a.yaml')] };
  assert.deepEqual(parseSuiteInputs(root, JSON.stringify(manifest)), { config: manifest.config, flows: manifest.flows });
  assert.throws(() => parseSuiteInputs(root, 'OK'));
  for (const bad of [{ schemaVersion: 2 }, { config: 'config.yaml' }, { flows: [] },
    { flows: ['test.yml'] }, { flows: [path.resolve('outside.yaml')] }, { flows: [manifest.config] }]) {
    assert.throws(() => parseSuiteInputs(root, JSON.stringify({ ...manifest, ...bad })), /文件清单无效/);
  }
});

test('dependency traversal retains differently cased children on POSIX', async () => {
  const root = path.resolve('project');
  const upper = path.join(root, 'A.yaml'), lower = path.join(root, 'a.yaml');
  const sources = new Map([[upper, '- runScript: upper.js'], [lower, '- runScript: lower.js']]);
  const { files } = await collectFlowFiles([upper, lower], async file => sources.get(file));
  if (process.platform === 'win32') {
    assert.equal(pathKey('D:\\Work\\Flow.YAML'), pathKey('d:\\work\\flow.yaml'));
  } else {
    assert.deepEqual(files, [upper, lower, path.join(root, 'upper.js'), path.join(root, 'lower.js')]);
  }
});

test('editor guard compares the file present on the mounted volume', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-document-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const upper = path.join(root, 'Draft.yaml'), lower = path.join(root, 'draft.yaml');
  await fs.writeFile(upper, 'one');
  await fs.writeFile(lower, 'two');
  assert.equal((await documentFileKey(upper)) === (await documentFileKey(lower)),
    (await fs.readdir(root)).length === 1);
  if (process.platform !== 'win32') {
    const alias = path.join(root, 'alias.yaml');
    await fs.symlink(upper, alias);
    assert.equal(await documentFileKey(alias), await documentFileKey(upper));
    assert.equal(await documentFileKey(upper), await documentFileKey(await fs.realpath(upper)));
  }
});
