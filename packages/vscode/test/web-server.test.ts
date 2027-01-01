import * as assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { serveWorkbench } from '../src/web-server';

test('the local workbench accepts a single tab, never exposes projects through GET and drains on loss',async t => {
  let received = '', closed = 0;
  const app = await serveWorkbench(0,send => ({
    async receive(input) { received = String(input.type); send({type:'ack'}); },
    async report(id) { return Buffer.from('document-' + id); },
    async close() { closed++; },
  }));
  t.after(() => app.close());
  const url = new URL(app.url), base = url.origin, launch = url.hash.slice(1);
  assert.equal(url.hostname,'127.0.0.1');
  const page = await fetch(base);
  const html = await page.text();
  assert.ok(!html.includes(launch));
  assert.ok(page.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
  assert.match(html,/data-host="web"/);
  for (const path of ['/media/recorder.css','/media/web-transport.js','/media/recorder.js','/media/workbench.js','/media/trace-view.js']) {
    const response = await fetch(base + path);
    assert.equal(response.status,200);
    assert.ok((await response.text()).length > 100);
  }
  for (const path of ['/project','/events','/media/../package.json','/media/recorder.js?file=/etc/passwd']) {
    assert.equal((await fetch(base + path)).status,404);
  }
  const wrong = request(base,{headers:{host:'other.test'}});
  wrong.end();
  const [result] = await once(wrong,'response');
  assert.equal(result.statusCode,403);
  result.resume();
  const post = (path: string, key: string, data: unknown = {},origin = base, mime='application/json') =>
    fetch(base + path,{method:'POST', headers:{Origin:origin,Authorization:'Bearer '+key,'Content-Type':mime},body:JSON.stringify(data)});
  assert.equal((await post('/session',launch,{},'https://other.test')).status,403);
  assert.equal((await post('/session',launch,{},base,'text/plain')).status,403);
  assert.equal((await post('/session','wrong')).status,403);
  const first = await post('/session',launch);
  const { key } = await first.json() as {key:string};
  assert.ok(key && key !== launch);
  assert.equal((await post('/session',launch)).status,403);
  assert.equal((await post('/events',launch)).status,403);
  assert.equal((await post('/command',key,{type:'connect'})).status,409);
  const connection = await post('/events',key);
  const stream = connection.body!.getReader();
  assert.equal((await post('/events',key)).status,409);
  assert.equal((await post('/command',key,{type:'connect'},'null')).status,403);
  assert.equal((await post('/command',key,[])).status,400);
  assert.equal((await post('/command',key,{type:'long',field:'a'.repeat(70000)})).status,400);
  assert.equal(received,'');
  assert.equal((await post('/command',key,{type:'refresh'})).status,202);
  let data = '';
  while (!data.includes('ack')) {
    const next = await stream.read();
    assert.equal(next.done,false);
    data += Buffer.from(next.value!).toString();
  }
  assert.equal(received,'refresh');
  assert.equal((await post('/report','wrong',{runId:'a'})).status,403);
  assert.equal(await (await post('/report',key,{runId:'a'})).text(),'document-a');
  await stream.cancel();
  await app.closed;
  await app.close();
  assert.equal(closed,1);
});

test('an unused link expires without opening a device',async () => {
  const server = await serveWorkbench(0,() => assert.fail('should never attach'),20);
  await server.closed;
  await assert.rejects(fetch(server.url));
});
