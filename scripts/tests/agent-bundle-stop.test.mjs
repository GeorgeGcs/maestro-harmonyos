import test from 'node:test';
import assert from 'node:assert/strict';
import { runCommand } from '../verify-agent-bundle.mjs';

test('bundle self-test bounds a stalled child even if it ignores SIGTERM', { timeout: 10_000 }, async () => {
  const result = await runCommand({
    executable: process.execPath,
    args: ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
  }, process.env, process.cwd(), 500);
  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
});
