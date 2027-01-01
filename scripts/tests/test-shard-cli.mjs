import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const java = process.env.MAESTRO_TEST_JAVA;
const cli = process.env.MAESTRO_TEST_CLI_DIRECTORY || process.env.MAESTRO_TEST_CLI;

test('installed replay validates the request before HDC and keeps stdout machine-readable', {
  skip: !java || !cli, timeout: 160_000,
}, async t => {
  const root = await fs.mkdtemp(path.join(process.env.MAESTRO_TEST_TEMP || tmpdir(), 'replay-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const invalid = '未保存参数.yaml';
  await fs.writeFile(path.join(root, invalid), 'appId: org.example.sample\n---\n- tapOn:\n    txet: Login\n');
  const env = { ...process.env, MAESTRO_HARMONYOS_HDC: path.join(root, 'absent-hdc'),
    MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true', MAESTRO_DISABLE_UPDATE_CHECK: 'true' };
  delete env.MAESTRO_HARMONYOS_INTERACTIVE;
  const invoke = (args, input, expected) => {
    const p = spawnSync(java, ['-Dfile.encoding=UTF-8', '--class-path', path.resolve(cli, 'lib', '*'),
      'maestro.cli.AppKt', '--platform', 'harmonyos', '--device', 'NO_DEVICE', 'harmonyos-replay', ...args],
    { cwd: root, env, input, encoding: 'utf8', windowsHide: true, timeout: 35_000 });
    if (p.error) throw p.error;
    assert.equal(p.status, expected, p.stderr);
    return p.stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  };
  const args = ['--output', 'session', '--', invalid];
  const events = invoke(args, 'run\r\nquit\r\n', 2);
  assert.deepEqual(events.map(e => e.event), ['ready', 'rejected']);
  assert.equal(events[1].reason, 'INVALID_INPUT');
  assert.ok(events.every(e => e.protocol === 'maestro.harmonyos.replay' && e.schemaVersion === 1));
  assert.deepEqual(await fs.readdir(path.join(root, 'session')), ['logs']);
  assert.deepEqual(invoke(args, 'run\n', 1), []);
  assert.deepEqual(invoke(['--count', '0', '--output', 'no-run', invalid], '', 1), []);
  assert.deepEqual(invoke(['--output', 'idle', invalid], '', 0).map(e => e.event), ['ready']);
  await assert.rejects(fs.stat(path.join(root, 'no-run')), { code: 'ENOENT' });
});

// This runs the installed distribution, catching option registration and stdout routing mistakes
// that do not surface when the Kotlin planner is called directly.
test('Git selection, shard identity and zero-device gates agree in the installed CLI', {
  skip: !java || !cli, timeout: 240_000,
}, async t => {
  const folder = await fs.mkdtemp(path.join(process.env.MAESTRO_TEST_TEMP || tmpdir(), 'shard-cli-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(folder, 'no-config'),
    MAESTRO_HARMONYOS_HDC: path.join(folder, 'hdc-does-not-exist'),
    MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true', MAESTRO_DISABLE_UPDATE_CHECK: 'true' });
  const call = (file, args, status = 0) => {
    const p = spawnSync(file, args, { cwd: folder, encoding: 'utf8', windowsHide: true, env, timeout: 35_000 });
    if (p.error) throw p.error;
    assert.equal(p.status, status, [p.stdout, p.stderr].join('\n'));
    return p;
  };
  const git = (...args) => call('git', ['-c', 'user.name=Suite Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=unused-hooks', '-c', 'core.autocrlf=false', ...args]);
  const run = (args, status) => call(java, ['-Dfile.encoding=UTF-8', '--class-path', path.resolve(cli, 'lib', '*'),
    'maestro.cli.AppKt', '--platform', 'harmonyos', ...args], status);
  const suite = 'cases 目录';
  const plan = (...args) => JSON.parse(run(['harmonyos-plan', ...args, suite]).stdout);
  const header = 'appId: org.example.fixture\n---\n';
  const child = path.join(folder, '共享.yaml');
  await fs.mkdir(path.join(folder, suite));
  await fs.writeFile(child, header + '- back\n');
  await fs.writeFile(path.join(folder, suite, 'a.yaml'), header + '- runFlow: ../共享.yaml\n');
  await fs.writeFile(path.join(folder, suite, 'b.yaml'), header + '- assertVisible: text\n');
  git('init', '--template=', '-q');
  git('add', '--', '.');
  git('commit', '-qm', 'Test inputs');
  const first = plan('--shard-split', '2');
  assert.equal(first.protocol, 'maestro.harmonyos.shard-plan');
  assert.equal(first.selected, 2);
  assert.deepEqual(first.shards.map(s => s.entries.length), [1, 1]);
  const entry = first.shards.flatMap(s => s.entries).find(f => f.file.endsWith('/a.yaml'));
  assert.match(entry.dependenciesSha256, /^[0-9a-f]{64}$/);
  const none = plan('--changed-since', 'HEAD');
  assert.equal(none.selection, 'none');
  assert.deepEqual(none.shards, []);
  const blocked = run(['test', '--changed-since', 'HEAD', '--shard-output', 'unused', suite], 2);
  assert.match(blocked.stderr, /No affected Flows/);
  await assert.rejects(fs.stat(path.join(folder, 'unused')), { code: 'ENOENT' });
  await fs.appendFile(child, '# updated\n');
  const update = plan('--changed-since', 'HEAD', '--shard-all', '2');
  assert.equal(update.selection, 'exact');
  assert.equal(update.selected, 1);
  assert.equal(update.total, 2);
  assert.equal(update.git.head, git('rev-parse', 'HEAD').stdout.trim());
  for (const slot of update.shards) {
    assert.deepEqual(slot.entries.map(f => f.file), [suite + '/a.yaml']);
    assert.equal(slot.entries[0].sha256, entry.sha256);
    assert.notEqual(slot.entries[0].dependenciesSha256, entry.dependenciesSha256);
  }
  assert.match(run(['harmonyos-plan', '--changed-since', 'absent-ref', suite], 2).stderr, /Git comparison/);
  assert.match(run(['harmonyos-plan', '--shard-all', '2', '--shard-split', '2', suite], 2).stderr, /Choose exactly one/);
});
