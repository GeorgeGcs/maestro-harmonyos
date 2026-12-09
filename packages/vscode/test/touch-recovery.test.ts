import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { execFile, execFileSync, type ExecFileOptions } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type { TouchLayouts } from '../src/touch-import';

test('archives stopped recordings and preserves oversized records while releasing the guard', {
  skip: process.platform === 'darwin' ? 'This shell fixture uses the device’s Linux core utilities.' : false,
}, async t => {
  const windows = process.platform === 'win32';
  const bash = windows ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe') : 'bash';
  const owner = randomUUID();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-touch-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const guard = path.join(root, 'maestro-touch');
  const record = path.join(root, 'record.csv');
  const retained = path.join(root, 'maestro-touch.' + owner + '.oversized', 'record.csv');
  const original = Buffer.alloc(4 * 1024 * 1024 + 1, 65);
  let active = false;
  // Only the device process inventory and the Windows emulation of its locked
  // directory descriptor are substituted. The file tests and renames are real.
  const ps = 'ps() { if test "$MAESTRO_FIXTURE_ACTIVE" = yes; then echo "uitest uiRecord record"; fi; }\n';
  const windowsStubs = 'flock() { return 0; }\n' +
    'stat() { if test "$3" = /proc/self/fd/9; then command stat -c "%d:%i" "$dir"; else command stat "$@"; fi; }\n';
  const runBash = execFile;
  let lastShellError = '';
  const childProcess = require('node:child_process') as typeof import('node:child_process');
  const originalExecFile = childProcess.execFile;
  const fixtureExecFile = (
    _hdc: string, args: string[], options: ExecFileOptions,
    callback: (error: Error | null, result?: { stdout: string }) => void,
  ) => {
    let command = args[3].replaceAll('/data/local/tmp/', '$MAESTRO_FIXTURE_ROOT/');
    if (windows) command = command.replace(') 9<"$dir"', ') 9</dev/null');
    return runBash(bash, ['--noprofile', '--norc', '-c', ps + (windows ? windowsStubs : '') + command], {
      ...options,
      encoding: 'utf8',
      env: { ...process.env, MAESTRO_FIXTURE_ROOT: root.replaceAll('\\', '/'), MAESTRO_FIXTURE_ACTIVE: active ? 'yes' : 'no' },
    }, (error, stdout, stderr) => { lastShellError = stderr || error?.message || ''; callback(error, { stdout }); });
  };
  Object.assign(childProcess, { execFile: fixtureExecFile });
  t.after(() => { Object.assign(childProcess, { execFile: originalExecFile }); });
  const { verifyTouchIdle } = require('../src/touch-recording') as typeof import('../src/touch-recording');
  const begin = async () => {
    await fs.mkdir(guard);
    await fs.writeFile(path.join(guard, 'owner'), owner);
    await fs.writeFile(path.join(guard, 'managed'), owner);
  };
  const archives: Buffer[] = [];
  const archive = async (events: Buffer, _layouts: TouchLayouts) => { archives.push(events); };
  const recover = (expected = owner) => verifyTouchIdle('fixture-hdc', 'fixture-device', archive, expected);

  await begin();
  const ordinary = Buffer.from('a stopped recording\n');
  await fs.writeFile(record, ordinary);
  assert.deepEqual((await recover().catch(error => { t.diagnostic(lastShellError); throw error; })).events, ordinary);
  assert.deepEqual(archives, [ordinary]);
  assert.equal((await recover()).recovered, false);

  await begin();
  await fs.writeFile(record, original);
  await fs.writeFile(path.join(guard, 'initial.json'), '{"attributes":{}}');
  active = true;
  await assert.rejects(recover(), /仍在进行/);
  active = false;
  await assert.rejects(recover(randomUUID()), /无法确认/);
  assert.deepEqual(await fs.readFile(record), original);
  const kept = await recover();
  assert.match(kept.retainedPath!, /maestro-touch\.[0-9a-f-]+\.oversized\/record\.csv$/);
  assert.deepEqual(await fs.readFile(retained), original);
  await fs.access(path.join(path.dirname(retained), 'initial.json'));
  assert.deepEqual(archives, [ordinary]);
  assert.equal((await recover()).recovered, false);

  await fs.rename(path.dirname(retained), guard);
  assert.equal((await recover()).retainedPath, kept.retainedPath);
  assert.deepEqual(await fs.readFile(retained), original);
});
