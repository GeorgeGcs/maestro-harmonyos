import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import * as path from 'node:path';
import { object } from './protocol';
import { workbenchPage } from './workbench-page';

export interface LocalClient {
  receive(message: Record<string, unknown>): Promise<void>;
  report(runId: unknown): Promise<Buffer>;
  close(): Promise<void>;
}

const media = new Set(['geometry.js','trace-view.js','workbench.js','web-transport.js','recorder.js','recorder.css']);
const ticket = () => randomBytes(32).toString('hex');
const maxRequest = 64 * 1024;

async function requestBody(request: IncomingMessage) {
  if (Number(request.headers['content-length']) > maxRequest) return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const bytes of request) {
    size += bytes.length;
    if (size > maxRequest) return;
    chunks.push(bytes);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return object(body) ? body : undefined;
  } catch { return; }
}

function reply(response: ServerResponse, code: number, value: string | Buffer = '', type = 'text/plain') {
  response.writeHead(code, { 'Content-Type': type + '; charset=utf-8' });
  response.end(value);
}

/**
 * One invocation belongs to one tab. The fragment is exchanged exactly once, never sent in
 * request URLs, cookies or the event stream. Closing the stream drains the owner before exit.
 */
export async function serveWorkbench(port: number, attach: (send: (message: object) => void) => LocalClient,
    startupTimeout = 5 * 60_000) {
  const launch = ticket();
  let key: string | undefined, host: string;
  let client: LocalClient | undefined, stream: ServerResponse | undefined;
  let heartbeat: NodeJS.Timeout | undefined, timer: NodeJS.Timeout;
  let resolve!: () => void, reject!: (reason: unknown) => void;
  const closed = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  let closing = false;
  const close = () => {
    if (!closing) {
      closing = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      stream?.end();
      const stopped = new Promise<void>(done => server.close(() => done()));
      server.closeAllConnections();
      void Promise.all([stopped, client?.close()]).then(() => resolve(), reject);
    }
    return closed;
  };
  const send = (message: object) => {
    if (!stream || stream.destroyed || closing) return;
    // Never buffer an unbounded series of full-size frames for a suspended tab.
    if (stream.writableLength > 48 * 1024 * 1024) { stream.destroy(); return; }
    stream.write(JSON.stringify(message) + '\n');
  };
  const fail = (error: unknown) => send({ type:'notice', message:error instanceof Error ? error.message : '工作台操作失败。' });

  async function route(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    if (closing || req.headers.host !== host) return reply(res,403);
    const url = req.url ?? '';
    if (req.method === 'GET') {
      if (url === '/') return reply(res,200,workbenchPage('web',ticket(), name => '/media/' + name, "'self'"),'text/html');
      const name = url.slice('/media/'.length);
      if (!url.startsWith('/media/') || !media.has(name)) return reply(res,404);
      const bytes = await fs.readFile(path.join(__dirname,'..','..','media',name));
      return reply(res,200,bytes,name.endsWith('.css') ? 'text/css' : 'text/javascript');
    }

    if (req.method !== 'POST' || req.headers.origin !== 'http://' + host ||
        req.headers['content-type'] !== 'application/json') return reply(res,403);
    const body = await requestBody(req);
    if (!body) return reply(res,400);
    if (url === '/session') {
      if (key || req.headers.authorization !== 'Bearer ' + launch) return reply(res,403);
      key = ticket();
      return reply(res,200,JSON.stringify({ key }),'application/json');
    }
    if (!key || req.headers.authorization !== 'Bearer ' + key) return reply(res,403);
    if (url === '/events') {
      if (stream) return reply(res,409);
      stream = res;
      res.on('close', () => { void close().catch(() => {}); });
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
      res.write('\n');
      client = attach(send);
      clearTimeout(timer);
      heartbeat = setInterval(() => { if (!res.destroyed) res.write('\n'); }, 10000);
      return;
    }
    if (!client) return reply(res,409);
    if (url === '/command') {
      if (typeof body.type !== 'string') return reply(res,400);
      // A run can last minutes. The event stream reports completion; stop must remain callable.
      void client.receive(body).catch(fail);
      return reply(res,202);
    }
    if (url === '/report') {
      try {
        const data = await client.report(body.runId);
        res.setHeader('Content-Disposition','attachment; filename="maestro-evidence.html"');
        return reply(res,200,data,'text/html');
      } catch (error) { fail(error); return reply(res,409); }
    }
    if (url === '/close') {
      res.once('finish', () => { void close().catch(() => {}); });
      return reply(res,204);
    }
    return reply(res,404);
  }

  const server = createServer({ requestTimeout:15000 }, (request,response) => {
    void route(request,response).catch(() => {
      if (!response.headersSent) reply(response,500);
      else response.destroy();
    });
  });
  server.headersTimeout = 10000;
  server.maxConnections = 16;
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(port,'127.0.0.1', () => { server.off('error', fail); ok(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('本地工作台未启动。');
  host = '127.0.0.1:' + address.port;
  timer = setTimeout(() => { void close().catch(() => {}); }, startupTimeout);
  return { url: 'http://' + host + '/#' + launch, close, closed };
}
