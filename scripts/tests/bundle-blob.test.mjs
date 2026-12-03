import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gitBlob } from '../agent-bundle.mjs';

test('Git blob identity is stable across buffer boundaries', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bundle-blob-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'member');
  for (const size of [0, 65536, 65537, 180004]) {
    const content = Buffer.alloc(size, 81);
    await fs.writeFile(file, content);
    const digest = createHash('sha1').update('blob ' + size + '\0').update(content).digest('hex');
    assert.equal(await gitBlob(file), digest);
  }
});
