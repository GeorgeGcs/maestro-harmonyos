import test from 'node:test';
import assert from 'node:assert/strict';
import { runLayoutCommand } from '../with-harmonyos-layout-rpc.mjs';

for (const [signal, exit] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  test('RPC wrapper bounds a running command after ' + signal, { timeout: 5000 }, async () => {
    const abort = new AbortController();
    const command = [process.execPath, '-e', "process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); setInterval(() => {}, 1000)"];
    const result = runLayoutCommand(command, process.env, abort.signal, 200);
    const timer = setTimeout(() => abort.abort(signal), 400);
    try { assert.equal(await result, exit); } finally { clearTimeout(timer); }
    assert.equal(await runLayoutCommand(['missing-child'], process.env, abort.signal), exit);
  });
}
