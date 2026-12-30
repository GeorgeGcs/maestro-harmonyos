import { randomBytes } from 'node:crypto';
import { createServer, Server, Socket } from 'node:net';
import { isAbsolute } from 'node:path';
import { object } from './protocol';
import { documentFileKey, pathKey } from './file-path';
import { boundedRead, replayFileHash } from './replay-evidence';

export interface DebugLaunch { port: number; token: string }
export interface DebugSource { file: string; key: string; hash: string; lines: Set<number> }
export interface DebugTarget { file: string; hash: string; command: string; line: number }
export interface DebugFrame { source: DebugSource; line: number; command: string }
export interface DebugPause {
  seq: number; reason: 'entry' | 'pause' | 'breakpoint' | 'step';
  frames: DebugFrame[]; variables: Record<string, string | null>;
}
export type Advance = 'continue' | 'stepIn' | 'next' | 'stepOut';
export interface DebugEvents {
  source(source: DebugSource): void;
  stopped(pause: DebugPause): void;
  failed(message: string): void;
  dirty(file: string): boolean;
}

export function debugWatches(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > 32 || input.some(name =>
    typeof name !== 'string' || !/^(?:output\.)?[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name))) {
    throw new Error('debugVariables 只接受最多 32 个变量名，如 CITY 或 output.count。');
  }
  return [...new Set<string>(input)];
}

const invalid = () => new Error('调试连接收到无效响应，本次执行已中止。');

/** Each CLI command needs a grant for its own sequence. The same YAML line may run many times. */
export class FlowDebug {
  private readonly sources = new Map<number, DebugSource>();
  private readonly breaks = new Map<string, Set<number>>();
  private readonly clients = new Set<Socket>();
  private server?: Server;
  private channel?: Socket;
  private heartbeat?: NodeJS.Timeout;
  private seq = 0;
  private targetDepth = -1;
  private route?: readonly DebugTarget[];
  get targetPending(): boolean { return !!this.route; }
  failureReason?: string;

  stopBeforeFailure(route: readonly DebugTarget[]): void {
    if (this.server || this.ended || !route.length) throw invalid();
    this.route = route;
  }
  private pending?: Omit<DebugPause, 'variables'>;
  private pauseRequested = false;
  private ended = false;
  private resuming = false;
  paused?: DebugPause;
  constructor(private readonly events: DebugEvents, private readonly variables: string[], private readonly stopOnEntry = true) {}

  async listen(): Promise<DebugLaunch> {
    if (this.server || this.ended) throw new Error('无法复用已启动或已停止的调试会话。');
    const token = randomBytes(32).toString('hex');
    const server = this.server = createServer(socket => this.accept(socket, token));
    server.maxConnections = 4;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    const address = server.address();
    if (this.ended || !address || typeof address === 'string') {
      server.close();
      throw new Error('调试会话已结束。');
    }
    server.on('error', () => this.abort('无法保持本地调试连接。'));
    return { port: address.port, token };
  }

  setBreakpoints(key: string, lines: number[]): DebugSource | undefined {
    this.breaks.set(key, new Set(lines));
    return [...this.sources.values()].find(source => source.key === key);
  }

  requestPause(): void {
    if (!this.paused && !this.pending) this.pauseRequested = true;
  }

  async resume(mode: Advance): Promise<void> {
    const pause = this.paused;
    if (!pause || this.ended || this.resuming) throw new Error('当前没有可继续的暂停步骤。');
    this.resuming = true;
    try {
      for (const source of this.sources.values()) await this.verify(source);
      if (pause !== this.paused || this.ended) throw new Error('本次暂停已结束。');
      this.targetDepth = mode === 'continue' ? -1 : mode === 'stepIn' ? Infinity :
        pause.frames.length - (mode === 'stepOut' ? 1 : 0);
      this.paused = undefined;
      clearInterval(this.heartbeat);
      this.send('run');
    } finally { this.resuming = false; }
  }

  stop(): void {
    if (this.ended) return;
    if (this.channel && this.seq) this.send('stop');
    this.dispose();
  }

  dispose(): void {
    this.ended = true;
    this.paused = this.pending = undefined;
    clearInterval(this.heartbeat);
    for (const socket of this.clients) socket.destroy();
    if (this.server?.listening) this.server.close();
  }

  private abort(message: string): void {
    if (this.ended) return;
    this.failureReason = message;
    this.stop();
    this.events.failed(message);
  }

  private accept(socket: Socket, token: string): void {
    if (this.ended || this.channel) { socket.destroy(); return; }
    this.clients.add(socket);
    socket.setNoDelay(true);
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => this.clients.delete(socket));
    socket.setEncoding('utf8');
    let buffer = '';
    let reading = Promise.resolve();
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 1024 * 1024) {
        if (socket === this.channel) this.abort('调试消息超过 1 MiB。');
        socket.destroy();
        return;
      }
      for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        if (socket !== this.channel) {
          let auth;
          try { auth = JSON.parse(line); } catch { socket.destroy(); return; }
          if (this.channel || auth?.type !== 'hello' || auth.protocol !== 1 || auth.token !== token) {
            socket.destroy();
            return;
          }
          this.channel = socket;
          socket.setTimeout(0);
          this.server?.close();
          for (const other of this.clients) if (other !== socket) other.destroy();
          socket.write(JSON.stringify({ type: 'ready', variables: debugWatches(this.variables) }) + '\n');
        } else {
          reading = reading.then(async () => {
            let value;
            try { value = JSON.parse(line); } catch { throw invalid(); }
            if (!this.ended) await this.message(value);
          }).catch(error => this.abort(error instanceof Error ? error.message : invalid().message));
        }
      }
    });
  }

  private send(type: 'run' | 'pause' | 'stop' | 'wait'): void {
    this.channel?.write(JSON.stringify({ type, seq: this.seq }) + '\n');
  }

  private async verify(source: DebugSource): Promise<void> {
    const bytes = await boundedRead(source.file, 8 * 1024 * 1024).catch(() => undefined);
    if (!bytes || replayFileHash(bytes) !== source.hash || this.events.dirty(source.file)) {
      throw new Error('Flow 已更改或无法核对。请恢复本次调试时的内容，或停止后重新启动。');
    }
  }

  private async message(message: unknown): Promise<void> {
    if (!object(message)) throw invalid();
    if (message.type === 'source') {
      const { path, hash, lines, id } = message;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || typeof path !== 'string' ||
          !isAbsolute(path) || !/\.ya?ml$/i.test(path) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) ||
          !Array.isArray(lines) || lines.some(n => !Number.isSafeInteger(n) || n < 1)) throw invalid();
      const source = { file: path, key: await documentFileKey(path), hash, lines: new Set<number>(lines) };
      await this.verify(source);
      this.sources.set(id, source);
      this.events.source(source);
      return;
    }
    if (message.type === 'paused') {
      const pending = this.pending;
      const vars = message.variables;
      if (!pending || pending.seq !== message.seq || !object(vars) || Object.keys(vars).some(k =>
        !this.variables.includes(k) || (vars[k] !== null && typeof vars[k] !== 'string'))) throw invalid();
      this.pending = undefined;
      this.paused = { ...pending, variables: vars as DebugPause['variables'] };
      this.heartbeat = setInterval(() => this.send('wait'), 2000);
      this.events.stopped(this.paused);
      return;
    }
    if (message.type !== 'step' || this.pending || this.paused || message.seq !== this.seq + 1 ||
        !Array.isArray(message.frames) || !message.frames.length) throw invalid();
    const frames = message.frames.map((f): DebugFrame => {
      const source = object(f) && typeof f.source === 'number' ? this.sources.get(f.source) : undefined;
      if (!source || !object(f) || typeof f.line !== 'number' || !source.lines.has(f.line) ||
          typeof f.command !== 'string' || !/^[\w$]{1,128}$/.test(f.command)) throw invalid();
      return { source, line: f.line, command: f.command };
    });
    this.seq++;
    const { source, line } = frames[0];
    let reached = false;
    if (this.route) {
      const expected = this.route[this.seq - 1];
      if (!expected || pathKey(source.file) !== pathKey(expected.file) || source.hash !== expected.hash ||
          line !== expected.line || frames[0].command !== expected.command) {
        throw new Error('本次执行路径与失败记录不一致，已在派发下一条命令前停止。');
      }
      reached = this.seq === this.route.length;
      if (reached) this.route = undefined;
    }
    const reason = this.pauseRequested ? 'pause' : reached || this.breaks.get(source.key)?.has(line) ? 'breakpoint' :
      this.seq === 1 && this.stopOnEntry && !this.route ? 'entry' : frames.length <= this.targetDepth ? 'step' : undefined;
    if (!reason) return this.send('run');
    this.pauseRequested = false;
    await this.verify(source);
    if (this.ended) return;
    this.pending = { seq: this.seq, reason, frames };
    this.send('pause');
  }
}
