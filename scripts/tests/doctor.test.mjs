import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const doctor = fileURLToPath(new URL('../doctor.mjs', import.meta.url));

test('an empty CI device argument cannot select host-only preflight', () => {
  for (const device of ['', '  ']) {
    const result = spawnSync(process.execPath, [doctor, '--device', device, '--json'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /nonempty device ID/);
    assert.equal(result.stdout, '');
  }
});
