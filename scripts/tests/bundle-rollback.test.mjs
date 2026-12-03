import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute, zip } from '../agent-bundle.mjs';

test('extraction rolls back staging when the destination is claimed before publication', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-extract-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), target = path.join(root, 'target'), archive = path.join(root, 'bundle.zip');
  const pwsh = process.env.AGENT_BUNDLE_PWSH ?? 'pwsh';
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'content.txt'), 'complete content');
  await zip('Pack', archive, source, pwsh);
  const script = `
    function New-Item {
      param($Path, $ItemType)
      Microsoft.PowerShell.Management\\New-Item -Path $Path -ItemType $ItemType -ErrorAction Stop
      [IO.Directory]::CreateDirectory($env:BUNDLE_TARGET) | Out-Null
      [IO.File]::WriteAllText((Join-Path $env:BUNDLE_TARGET 'owner.txt'), 'other owner')
    }
    & $env:BUNDLE_HELPER -Mode Extract -Archive $env:BUNDLE_ARCHIVE -Directory $env:BUNDLE_TARGET
  `;
  const env = { ...process.env, BUNDLE_HELPER: fileURLToPath(new URL('../agent-bundle-zip.ps1', import.meta.url)),
    BUNDLE_ARCHIVE: archive, BUNDLE_TARGET: target };
  await assert.rejects(execute(pwsh, ['-NoProfile', '-NonInteractive', '-Command', script], { env, windowsHide: true }));
  assert.deepEqual(await fs.readdir(target), ['owner.txt']);
  assert.equal(await fs.readFile(path.join(target, 'owner.txt'), 'utf8'), 'other owner');
  assert.deepEqual((await fs.readdir(root)).filter(name => name.startsWith('.maestro-extract-')), []);
  const retry = path.join(root, 'retry');
  await zip('Extract', archive, retry, pwsh);
  assert.equal(await fs.readFile(path.join(retry, 'content.txt'), 'utf8'), 'complete content');
});
