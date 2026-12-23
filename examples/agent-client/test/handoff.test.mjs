import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { flowEnvironment, prepareHandoff, spawnHandoff, verifyHandoff } from '../handoff.mjs';

const execute = promisify(execFile);
const java = process.env.MAESTRO_TEST_JAVA, cliDirectory = process.env.MAESTRO_TEST_CLI;
const enabled = Boolean(java && cliDirectory);
const requireFlowCheck = process.env.MAESTRO_TEST_REQUIRE_FLOW_CHECK === '1';
const appId = 'org.example.handoff';
async function fixture(t) {
  const parent = path.resolve('artifacts/agent-handoff-tests'); await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-')), sourceRoot = path.join(root, 'source');
  await fs.mkdir(sourceRoot); const flow = path.join(sourceRoot, 'main.yaml');
  t.diagnostic('Host-only handoff evidence: ' + root);
  return { root, sourceRoot, flow, async write(text) { await fs.writeFile(flow, text); },
    prepare(extra = {}) { return prepareHandoff({ flow, sourceRoot, java, cliDirectory,
      environment: flowEnvironment(appId), directory: path.join(root, 'inspection'), ...extra }); } };
}

test('handoff parameters preserve values without shell parsing and bind APP_ID', () => {
  const env = flowEnvironment(appId, ['TEXT=中文 "quote" = value', 'EMPTY=']);
  assert.deepEqual(env.args, ['-e', 'TEXT=中文 "quote" = value', '-e', 'EMPTY=', '-e', 'APP_ID=' + appId]);
  for (const entries of [['A'], ['=v'], ['X=1','X=2'], ['APP_ID=foreign'], ['MAESTRO_SHARD_ID=2']]) assert.throws(() => flowEnvironment(appId, entries));
});

async function launched(executable, args, env) {
  const child = spawnHandoff(executable, args, env);
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  const timer = setTimeout(() => child.kill(), 60000);
  try {
    const [code] = await once(child, 'close');
    assert.equal(code, 0, stderr);
    return JSON.parse(stdout);
  } finally { clearTimeout(timer); }
}

test('native handoff keeps quotes, trailing backslashes, empty arguments and wildcards literal', async () => {
  const args = ['', 'demo💡.yaml', 'a b', 'TEXT=中文 "quote" = value', 'TEXT=\\\\"quoted"', 'end\\', 'end\\\\',
    'literal?*', '%COMSPEC%', 'a & b | c'];
  const result = await launched(process.execPath, ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...args], process.env);
  assert.deepEqual(result, args);
});

test('Windows JDK handoff selects the frozen Unicode Flow despite a matching ASCII sibling', {
  skip: !enabled || process.platform !== 'win32',
}, async t => {
  const f = await fixture(t);
  const flow = path.join(f.sourceRoot, 'demo💡.yaml');
  await fs.writeFile(flow, 'appId: org.example.handoff\n---\n- runFlow: demo01.yaml\n- assertScreenshot: reference\n');
  await fs.writeFile(path.join(f.sourceRoot, 'demo01.yaml'), 'appId: org.example.handoff\n---\n- back\n');
  await fs.copyFile(new URL('../../../docs/images/component-collection-button.png', import.meta.url), path.join(f.sourceRoot, 'reference.png'));
  const plan = await f.prepare({ flow, assets: ['reference.png'] });
  const args = ['--enable-native-access=ALL-UNNAMED', '-Dfile.encoding=UTF-8', '-Duser.home=' + f.root, '-Djava.io.tmpdir=' + f.root,
    '-classpath', path.join(cliDirectory, 'lib', '*'), 'maestro.cli.AppKt', '--platform', 'harmonyos'];
  const env = { ...process.env, MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true',
    MAESTRO_DISABLE_UPDATE_CHECK: 'true', MAESTRO_HARMONYOS_HDC: path.join(f.root, 'never-run-hdc.exe') };
  if (!requireFlowCheck && plan.flowCheck === null) {
    // The older CLI exposes only directory selection as an offline command.
    const selected = path.join(f.root, 'demo💡'), sibling = path.join(f.root, 'demo01');
    await fs.mkdir(selected); await fs.mkdir(sibling);
    await fs.copyFile(path.join(f.sourceRoot, 'demo01.yaml'), path.join(selected, 'selected.yaml'));
    await fs.copyFile(path.join(f.sourceRoot, 'demo01.yaml'), path.join(sibling, 'wrong.yaml'));
    const result = await launched(java, [...args, 'harmonyos-flow-inputs', selected], env);
    assert.deepEqual(result.flows, [path.join(selected, 'selected.yaml')]);
    return;
  }
  const result = await launched(java, [...args, 'harmonyos-check', '--format', 'json', '--', plan.flow], env);
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.assets, [{ kind: 'screenshot', path: path.join(path.dirname(plan.flow), 'reference.png') }]);
});

test('native handoff parser snapshots child dependencies without evaluating JavaScript', { skip: !enabled }, async t => {
  const f = await fixture(t); await fs.mkdir(path.join(f.sourceRoot, 'common'));
  await fs.writeFile(path.join(f.sourceRoot, 'common/child.yaml'), 'appId: ${APP_ID}\n---\n- assertVisible: ${TEXT}\n');
  await fs.writeFile(path.join(f.sourceRoot, 'common/helper.js'), 'throw new Error("Never evaluate during inspection");\n');
  await f.write('appId: ${APP_ID}\n---\n- runFlow:\n    file: common/child.yaml\n    env:\n      TEXT: Ready\n- runScript: common/helper.js\n');
  const plan = await f.prepare(); assert.equal(plan.sources.length, 3); assert.equal(plan.scriptsExecuted, false);
  if (requireFlowCheck) assert.ok(plan.flowCheck, 'Expected an offline-capable CLI');
  assert.equal(plan.env.APP_ID, appId); await verifyHandoff(plan);
  await fs.appendFile(f.flow, '\n# original changed after preparation\n'); await verifyHandoff(plan);
  await fs.appendFile(plan.sources[0].path, '\n# frozen input changed\n'); await assert.rejects(verifyHandoff(plan), /changed/);
});

test('native handoff freezes nested screenshot and media inputs once, preserving relative names and hashes', { skip: !enabled }, async t => {
  const f = await fixture(t), common = path.join(f.sourceRoot, 'common');
  await fs.mkdir(common);
  const reference = path.join(common, '基准.png'), media = path.join(f.sourceRoot, 'sample.png');
  const png = await fs.readFile(new URL('../../../docs/images/component-collection-button.png', import.meta.url));
  await fs.writeFile(reference, png); await fs.writeFile(media, png);
  await fs.writeFile(path.join(common, 'child.yaml'), [
    'appId: ${APP_ID}', '---', '- assertScreenshot: 基准', '- addMedia:', '    - ../sample.png', '',
  ].join('\n'));
  await f.write('appId: ${APP_ID}\n---\n- runFlow: common/child.yaml\n- runFlow: common/child.yaml\n');
  const plan = await f.prepare({ assets: ['common/基准.png'] });
  const files = plan.sources.filter(file => file.kind === 'asset');
  if (!requireFlowCheck && plan.flowCheck === null) {
    assert.deepEqual(files.map(file => file.assetKinds), [['manual']]);
    t.diagnostic('Legacy CLI kept explicit assets only.');
    return;
  }
  assert.equal(plan.flowCheck.status, 'passed');
  assert.equal(files.length, 2);
  const image = files.find(file => file.relative === path.join('common', '基准.png'));
  const sample = files.find(file => file.relative === 'sample.png');
  assert.deepEqual(image.assetKinds, ['screenshot', 'manual']);
  assert.deepEqual(sample.assetKinds, ['media']);
  for (const file of files) assert.deepEqual(await fs.readFile(file.path), png);
  await fs.appendFile(reference, 'original changed'); await verifyHandoff(plan);
  await fs.appendFile(sample.path, 'copy changed'); await assert.rejects(verifyHandoff(plan), /changed/);
  await fs.writeFile(sample.path, png); await verifyHandoff(plan);
  const extra = path.join(path.dirname(image.path), 'unlisted.png');
  await fs.writeFile(extra, png); await assert.rejects(verifyHandoff(plan), /file set changed/);
  await fs.unlink(extra);
  await fs.appendFile(plan.inspection.path, '\n'); await assert.rejects(verifyHandoff(plan), /changed/);
});

test('native handoff blocks static errors before the bridge and preserves conditional diagnostics', { skip: !enabled }, async t => {
  const f = await fixture(t);
  await f.write('appId: ${APP_ID}\n---\n- assertVisible: Ready\n');
  if (!requireFlowCheck && (await f.prepare()).flowCheck === null) {
    t.diagnostic('Legacy CLI does not provide platform checks.');
    return;
  }
  await f.write('appId: ${APP_ID}\n---\n- runFlow:\n    when:\n      visible: Maybe\n    commands:\n      - setLocation: { latitude: 31, longitude: 121 }\n');
  const plan = await f.prepare({ directory: path.join(f.root, 'conditional') });
  assert.equal(plan.flowCheck.status, 'deferred');
  assert.ok(plan.flowCheck.diagnostics.some(item => item.severity === 'warning'));
  const child = path.join(f.sourceRoot, 'sub/syntax.yaml');
  await fs.mkdir(path.dirname(child));
  await fs.writeFile(child, 'appId: example.child\n---\n- assertVisble: Submit\n');
  for (const [code, body] of [['MISSING_SCREENSHOT', 'assertScreenshot: missing'],
    ['UNSUPPORTED_COMMAND', 'setLocation: { latitude: 31, longitude: 121 }'], ['FLOW_SYNTAX', 'runFlow: sub/syntax.yaml']]) {
    await f.write('appId: ${APP_ID}\n---\n- ' + body + '\n');
    const artifacts = path.join(f.root, code);
    await assert.rejects(execute(process.execPath, ['examples/agent-client/run.mjs', '--java', java, '--cli-dir', cliDirectory,
      '--device', 'never-used', '--app', appId, '--ability', 'EntryAbility', '--assert-text', 'Ready',
      '--handoff-flow', f.flow, '--artifacts', artifacts], { timeout: 60000, windowsHide: true }), error => {
      assert.match(error.stderr, new RegExp(code));
      if (code === 'FLOW_SYNTAX') {
        assert.ok(error.stderr.includes(child + ':3:15'));
        assert.doesNotMatch(error.stderr, /InvocationTargetException/);
      }
      return true;
    });
    const [id] = await fs.readdir(path.join(artifacts, 'client'));
    const output = path.join(artifacts, 'client', id);
    await assert.rejects(fs.access(path.join(output, 'bridge.stderr.log')), { code: 'ENOENT' });
    await assert.rejects(fs.access(path.join(output, 'handoff-input/plan.json')), { code: 'ENOENT' });
    const response = JSON.parse(await fs.readFile(path.join(output, 'handoff-input/response.json'), 'utf8'));
    assert.equal(response.flowCheck.status, 'blocked');
    if (code === 'FLOW_SYNTAX') {
      const [issue] = response.flowCheck.diagnostics;
      assert.equal(issue.file, child);
      assert.equal(issue.line, 3);
      assert.equal(issue.column, 15);
      assert.match(issue.message, /assertVisble/);
      assert.deepEqual(response.flowCheck.assets, []);
    }
  }
});

test('chained onFlowStart hooks visit each child once without serializing child scripts', { skip: !enabled }, async t => {
  const f = await fixture(t), levels = requireFlowCheck ? 17 : 3;
  await f.write('appId: ${APP_ID}\n---\n- runFlow: hook-0.yaml\n');
  for (let i = 0; i < levels; i++) {
    const hook = i === levels - 1 ? 'runScript: leaf.js' : `runFlow: hook-${i + 1}.yaml`;
    await fs.writeFile(path.join(f.sourceRoot, `hook-${i}.yaml`), `appId: org.example.handoff\nonFlowStart:\n  - ${hook}\n---\n- assertVisible: Ready\n`);
  }
  await fs.writeFile(path.join(f.sourceRoot, 'leaf.js'), 'throw new Error("${NEVER_READ_THIS_AS_A_PARAMETER}");');
  const plan = await f.prepare();
  assert.equal(plan.sources.length, levels + 2);
  if (requireFlowCheck || plan.flowCheck !== null) assert.equal(plan.flowCheck.status, 'passed');
});

test('a deferred asset can be supplied manually, but an absolute reference cannot bypass the copy', { skip: !enabled }, async t => {
  const f = await fixture(t), baseline = path.join(f.sourceRoot, 'baseline.png');
  await fs.copyFile(new URL('../../../docs/images/component-collection-button.png', import.meta.url), baseline);
  await f.write('appId: ${APP_ID}\n---\n- assertScreenshot: ${REFERENCE}\n');
  const plan = await f.prepare({ environment: flowEnvironment(appId, ['REFERENCE=baseline.png']), assets: ['baseline.png'] });
  assert.deepEqual(plan.sources.find(file => file.kind === 'asset').assetKinds, ['manual']);
  if (requireFlowCheck || plan.flowCheck !== null) {
    assert.equal(plan.flowCheck.status, 'deferred');
    assert.ok(plan.flowCheck.diagnostics.some(item => item.code === 'DYNAMIC_REFERENCE'));
  }
  const absolute = JSON.stringify(baseline.replaceAll('\\', '/'));
  const absoluteCommands = [['assertScreenshot', absolute]];
  if (plan.flowCheck !== null) absoluteCommands.push(['addMedia', '[' + absolute + ']']);
  for (const [name, value] of absoluteCommands) {
    await f.write('appId: ${APP_ID}\n---\n- ' + name + ': ' + value + '\n');
    await assert.rejects(f.prepare({ directory: path.join(f.root, name) }), /asset paths must be relative/);
  }
});

test('handoff keeps relative dependency names when the parser and caller use different temp paths', { skip: !enabled }, async t => {
  const root = await fs.mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'Maestro 交接🧪-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, 'source');
  await fs.mkdir(sourceRoot);
  const flow = path.join(await fs.realpath(sourceRoot), 'main.yaml');
  await fs.writeFile(flow, 'appId: ${APP_ID}\n---\n- runFlow: 子🧪.yaml\n');
  await fs.writeFile(path.join(sourceRoot, '子🧪.yaml'), 'appId: ${APP_ID}\n---\n- assertVisible: Ready\n');
  const directory = path.join(root, 'inspection');
  const plan = await prepareHandoff({ flow, sourceRoot, java, cliDirectory: path.relative(process.cwd(), cliDirectory),
    environment: flowEnvironment(appId), directory: path.relative(process.cwd(), directory) });
  assert.deepEqual(plan.sources.map(entry => entry.relative).sort(), ['main.yaml', '子🧪.yaml']);
  assert.equal(await fs.realpath(plan.flow), await fs.realpath(path.join(directory, 'sources', 'main.yaml')));
  await verifyHandoff(plan);
});

test('handoff preserves explicitly listed script data paths and rejects escaping assets', { skip: !enabled }, async t => {
  const f = await fixture(t); await fs.mkdir(path.join(f.sourceRoot, 'data'));
  await fs.writeFile(path.join(f.sourceRoot,'data/payload.txt'), '中文 payload');
  await f.write('appId: ${APP_ID}\n---\n- assertVisible: Ready\n');
  await fs.writeFile(path.join(f.sourceRoot, 'data/second.txt'), 'second');
  const plan = await f.prepare({assets:['data/payload.txt', process.platform === 'win32' ? 'DATA/second.txt' : 'data/second.txt']});
  assert.equal(await fs.readFile(path.join(path.dirname(plan.flow),'data/payload.txt'),'utf8'), '中文 payload');
  assert.equal(await fs.readFile(path.join(path.dirname(plan.flow), 'data/second.txt'), 'utf8'), 'second');
  assert.equal(plan.sources.find(item => item.kind === 'asset').relative, path.join('data','payload.txt'));
  await assert.rejects(f.prepare({directory:path.join(f.root,'escape'),assets:['../private.txt']}), /escapes/);
});

test('native Flow environment is defined before configuration and hooks', { skip: !enabled }, async t => {
  const f = await fixture(t);
  await f.write('appId: ${BUNDLE_ID}\nenv:\n  BUNDLE_ID: org.example.local\n  LABEL: Ready\nonFlowStart:\n  - assertVisible: ${LABEL}\n---\n- assertVisible: ${LABEL}\n');
  const plan = await f.prepare(); assert.equal(plan.sources.length, 1);
});

test('built-in Maestro names and inline script locals are not missing external parameters', { skip: !enabled }, async t => {
  const f = await fixture(t);
  await f.write('appId: ${APP_ID}\n---\n- assertVisible: ${MAESTRO_FILENAME}\n- assertVisible: ${MAESTRO_DEVICE_UDID}\n- assertVisible: ${MAESTRO_SHARD_ID}\n- assertVisible: ${MAESTRO_SHARD_INDEX}\n- evalScript: |\n    ${const localName = "Ready"; output.label = `${localName}`;}\n');
  const plan = await f.prepare(); assert.equal(plan.scriptsExecuted, false);
});

test('JavaScript constants and conditional variables are not required handoff parameters', { skip: !enabled }, async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.sourceRoot, 'conditional.yaml'), [
    'appId: org.example.child', 'env: {LOCAL: "${CHILD_ENV}"}', 'onFlowStart:', '  - inputText: "${START}"',
    'onFlowComplete:', '  - inputText: "${FINISH}"', '---', '- inputText: "${CHILD_BODY}"', '- runScript: child.js', '',
  ].join('\n'));
  await fs.writeFile(path.join(f.sourceRoot, 'child.js'), 'throw new Error("Never execute");\n');
  await f.write([
    'appId: ${APP_ID}', 'env: {COUNT: 1}', 'onFlowStart:',
    '  - repeat: {times: 0, commands: [{inputText: "${UNUSED}"}]}', '---',
    '- assertTrue: {condition: "${true}"}', '- inputText: "${null} ${NaN} ${Infinity}"',
    '- runFlow: {when: {true: "${false}"}, commands: [{inputText: "${FALSE_ONLY}"}]}',
    '- runFlow: {when: {true: "${undefined}"}, commands: [{inputText: "${UNDEFINED_ONLY}"}]}',
    '- runFlow: {when: {true: false}, commands: [{inputText: "${NEVER}"}]}',
    '- runFlow: {when: {platform: iOS}, commands: [{inputText: "${IOS_ONLY}"}]}',
    '- runFlow: {when: {visible: Login}, file: conditional.yaml}',
    '- repeat: {times: "${COUNT}", commands: [{inputText: "${DYNAMIC}"}]}', '',
  ].join('\n'));
  const plan = await f.prepare();
  assert.equal(plan.scriptsExecuted, false);
  assert.deepEqual(plan.sources.map(item => item.relative).sort(), ['child.js', 'conditional.yaml', 'main.yaml']);
  await verifyHandoff(plan);
});

test('direct guard and count inputs, applicable branches and required hooks still block handoff', { skip: !enabled }, async t => {
  const f = await fixture(t);
  await f.write([
    'appId: ${APP_ID}', 'onFlowStart:', '  - inputText: "${START}"', '---',
    '- runFlow: {when: {true: "${GUARD}"}, commands: [{inputText: "${MAYBE}"}]}',
    '- runFlow: {when: {platform: HarmonyOS}, commands: [{inputText: "${PLATFORM}"}]}',
    '- runFlow: {when: {true: true}, commands: [{inputText: "${TRUTHY}"}]}',
    '- repeat: {times: "${COUNT}", commands: [{inputText: "${POSSIBLE}"}]}',
    '- repeat: {times: 1, commands: [{inputText: "${ONCE}"}]}',
    '- retry: {maxRetries: 0, commands: [{inputText: "${ATTEMPT}"}]}', '',
  ].join('\n'));
  await assert.rejects(f.prepare(), error => {
    assert.match(error.message, /Missing handoff parameters.*\[ATTEMPT, COUNT, GUARD, ONCE, PLATFORM, START, TRUTHY\]/);
    return true;
  });
  await assert.rejects(fs.access(path.join(f.root, 'inspection/plan.json')), { code: 'ENOENT' });
});

test('escaped Maestro expressions remain literal text', { skip: !enabled }, async t => {
  const f = await fixture(t);
  await f.write("appId: ${APP_ID}\n---\n- assertVisible: '\\${LITERAL}'\n");
  const plan = await f.prepare(); assert.equal(plan.sources.length, 1);
});

test('runFlow configuration cannot borrow a variable defined only inside the child', { skip: !enabled }, async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.sourceRoot,'child.yaml'), 'appId: ${CHILD_APP}\nenv:\n  CHILD_APP: org.example.child\n---\n- assertVisible: Ready\n');
  await f.write('appId: ${APP_ID}\n---\n- runFlow: child.yaml\n');
  await assert.rejects(f.prepare(), /Missing handoff parameters.*CHILD_APP/);
});

for (const kind of ['runFlow', 'runScript']) {
  test(`handoff rejects absolute ${kind} paths that would bypass the saved copy`, { skip: !enabled }, async t => {
    const f = await fixture(t), dependency = path.join(f.sourceRoot, kind === 'runFlow' ? 'child.yaml' : 'helper.js');
    await fs.writeFile(dependency, kind === 'runFlow' ? 'appId: org.example.child\n---\n- assertVisible: Ready\n' : 'output.label = "Ready";');
    await f.write('appId: ${APP_ID}\n---\n- ' + kind + ': ' + JSON.stringify(dependency.replaceAll('\\','/')) + '\n');
    await assert.rejects(f.prepare(), /paths must be static and relative/);
  });
}

for (const mode of ['missing-parameter', 'invalid-yaml', 'missing-child', 'outside-child', 'dynamic-child']) {
  test(`handoff rejects ${mode} before bridge startup`, { skip: !enabled }, async t => {
    const f = await fixture(t);
    if (mode === 'missing-parameter') await f.write('appId: ${APP_ID}\n---\n- assertVisible: ${UNSET}\n');
    if (mode === 'invalid-yaml') await f.write('appId: [broken\n---\n- tapOn: x\n');
    if (mode === 'missing-child') await f.write('appId: ${APP_ID}\n---\n- runFlow: absent.yaml\n');
    if (mode === 'outside-child') { await fs.writeFile(path.join(f.root,'outside.yaml'),'appId: x\n---\n[]\n'); await f.write('appId: ${APP_ID}\n---\n- runFlow: ../outside.yaml\n'); }
    if (mode === 'dynamic-child') { await fs.writeFile(path.join(f.sourceRoot,'${CHILD}.yaml'),'appId: x\n---\n[]\n'); await f.write('appId: ${APP_ID}\n---\n- runFlow: ${CHILD}.yaml\n'); }
    await assert.rejects(f.prepare(), /before connecting/);
    await assert.rejects(fs.access(path.join(f.root,'inspection/plan.json')), { code: 'ENOENT' });
  });
}

test('public check-only command accepts parameters without a device or HDC', { skip: !enabled }, async t => {
  const f = await fixture(t); await f.write('appId: ${APP_ID}\n---\n- assertVisible: ${TEXT}\n');
  const {stdout} = await execute(process.execPath, ['examples/agent-client/run.mjs', '--check-only', '--java', java,
    '--cli-dir', cliDirectory, '--app', appId, '--artifacts', path.join(f.root,'output'), '--handoff-flow', f.flow, '-e', 'TEXT=Ready'],
  { windowsHide: true, timeout: 60000, env: {...process.env, MAESTRO_HARMONYOS_HDC:path.join(f.root,'never-run-hdc.exe')} });
  assert.match(stdout, /no bridge or device commands/);
  const invocations=await fs.readdir(path.join(f.root,'output/client')); assert.equal(invocations.length,1);
  await assert.rejects(fs.access(path.join(f.root,'output/client',invocations[0],'bridge.stderr.log')), {code:'ENOENT'});
});

test('normal handoff rejects a missing Flow before opening the bridge', { skip: !enabled }, async t => {
  const f = await fixture(t);
  await assert.rejects(execute(process.execPath, ['examples/agent-client/run.mjs', '--java', java,
    '--cli-dir', cliDirectory, '--device', 'unused-device', '--app', appId, '--ability', 'EntryAbility',
    '--assert-text', 'Ready', '--artifacts', path.join(f.root,'output'), '--handoff-flow', f.flow],
  { windowsHide: true, timeout: 60000, env: {...process.env, MAESTRO_HARMONYOS_HDC:path.join(f.root,'never-run-hdc.exe')} }), /ENOENT/);
  const invocations=await fs.readdir(path.join(f.root,'output/client')); assert.equal(invocations.length,1);
  await assert.rejects(fs.access(path.join(f.root,'output/client',invocations[0],'bridge.stderr.log')), {code:'ENOENT'});
});
