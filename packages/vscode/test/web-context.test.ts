import { strict as assert } from 'node:assert';
import test from 'node:test';
import { parseSnapshot } from '../src/protocol';
import { webContext, webHint } from '../src/web-context';

const ready = { version: 1, windows: 1, views: 2, matches: 1, view: 2, window: 1, status: 'READY' };
const native = { snapshotId: 'snap', width: 20, height: 30, nodes: [],
  screenshot: { mimeType: 'image/png', base64: 'iVBORw0KGgoAAA' } };

test('native snapshots show an ordinal only, never the debugging URL or other arbitrary metadata', () => {
  assert.equal(parseSnapshot(native).webContext, undefined);
  const parsed = parseSnapshot({ ...native, webContext: { ...ready, url: 'https://example.test/private', serial: 'private' } });
  assert.deepEqual(parsed.webContext, ready);
  assert.deepEqual(webHint(parsed.webContext, 'snap'), { inspect: true, title: '窗口 1/1 · Web 控件 2/2',
    detail: '已找到指定的原生 Web 控件，尚未核对网页。' });
  for (const invalid of [null, 'READY', { status: '__proto__' }, { status: 'VERIFIED' }, { version: 2 },
    { window: 0 }, { windows: 0 }, { view: 3 }, { view: 0 }, { views: 1.1 }, { matches: 2 }, { matches: 0 }]) {
    const raw = invalid && typeof invalid === 'object' ? { ...ready, ...invalid } : invalid;
    assert.equal(parseSnapshot({ ...native, webContext: raw }).webContext, undefined);
  }
});

test('only a unique explicit target offers a Web check, and no check result survives a page change', () => {
  const info = webContext(ready);
  const reply = { snapshotId: 'snap', status: 'VERIFIED' };
  assert.match(webHint(info, 'snap', reply)!.detail, /文档标记一致/);
  assert.match(webHint(info, 'new', reply)!.detail, /尚未核对/);
  assert.match(webHint(info, 'snap', { ...reply, status: 'toString' })!.detail, /尚未核对/);
  for (const status of ['NOT_CONFIGURED', 'NO_WEB', 'CONFIG_INVALID', 'OTHER_APP', 'TARGET_REQUIRED', 'NOT_FOUND', 'AMBIGUOUS', 'WINDOW_UNKNOWN']) {
    const result = webHint(webContext({ ...ready, status, matches: status === 'AMBIGUOUS' ? 2 : 0 }), 'snap', reply);
    assert.equal(result?.inspect, false);
    assert.doesNotMatch(result!.detail, /标记一致/);
  }
  for (const status of ['PROCESS_UNVERIFIED', 'FORWARD_UNVERIFIED', 'PAGE_UNVERIFIED', 'UNAVAILABLE']) {
    const result = webHint(info, 'snap', { ...reply, status });
    assert.doesNotMatch(result!.detail, /尚未核对|标记一致/);
  }
});
