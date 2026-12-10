import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { MAX_BRIDGE_RESPONSE_BYTES, object, Transport } from './protocol';
import { stopOwnProcess } from './launcher';

export interface Launch { executable: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }
export class BridgeError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'BridgeError'; }
}
interface Pending { id: number; resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }

/** One request at a time. Timeouts stop the process; side effects are never retried. */
export class BridgeClient implements Transport {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly diagnosticDecoder = new StringDecoder('utf8');
  private fragments: Buffer[] = [];
  private responseBytes = 0;
  private nextId = 1;
  private pending: Pending | undefined;
  private failed: Error | undefined;
  private closing?: Promise<void>;
  private readonly exited: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly terminalListeners = new Set<(error: Error) => void>();

  constructor(launch: Launch, private readonly log: (message: string) => void, private readonly timeoutMs = 90000) {
    this.child = spawn(launch.executable, launch.args, { cwd: launch.cwd, env: launch.env, shell: false, windowsHide: true, stdio: 'pipe' });
    this.exited = new Promise(resolve => this.child.once('close', () => resolve()));
    this.child.stdout.on('data', (data: Buffer) => this.accept(data));
    this.child.stderr.on('data', (data: Buffer) => this.log(this.diagnosticDecoder.write(data)));
    this.child.on('error', error => this.fail(error));
    this.child.stdin.on('error', error => this.fail(error));
    this.child.once('close', code => this.fail(new Error(`本地会话已退出（${code ?? '终止'}）。请重新连接设备。`)));
  }

  request(method: string, params: object = {}): Promise<unknown> {
    const run = this.queue.then(() => this.send(method, params));
    this.queue = run.catch(() => undefined);
    return run;
  }

  onTerminated(listener: (error: Error) => void): () => void {
    this.terminalListeners.add(listener);
    if (this.failed) listener(this.failed);
    return () => this.terminalListeners.delete(listener);
  }

  private send(method: string, params: object): Promise<unknown> {
    if (this.closing) return Promise.reject(new Error('本地会话已关闭。'));
    if (this.failed) return Promise.reject(this.failed);
    const id = this.nextId++;
    const request = JSON.stringify({ id, method, params });
    if (Buffer.byteLength(request, 'utf8') > 64 * 1024) return Promise.reject(new Error('操作参数超过 64 KiB。'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error('设备操作超时，执行结果不确定。已结束会话；请检查手机后重新连接，勿直接重复操作。'));
        void stopOwnProcess(this.child);
      }, this.timeoutMs);
      this.pending = { id, resolve, reject, timer };
      this.child.stdin.write(request + '\n', 'utf8', error => { if (error) this.fail(error); });
    });
  }

  private accept(chunk: Buffer): void {
    if (this.failed) return;
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const fragment = chunk.subarray(start, newline < 0 ? chunk.length : newline);
      this.responseBytes += fragment.length;
      if (this.responseBytes > MAX_BRIDGE_RESPONSE_BYTES) {
        this.fail(new Error('桥接响应超过 32 MiB，已结束会话。')); void stopOwnProcess(this.child); return;
      }
      if (fragment.length) this.fragments.push(fragment);
      if (newline < 0) return;
      const line = Buffer.concat(this.fragments, this.responseBytes).toString('utf8').trim();
      this.fragments = [];
      this.responseBytes = 0;
      start = newline + 1;
      if (!line) continue;
      let response: unknown;
      try { response = JSON.parse(line); } catch { this.fail(new Error('桥接输出不是有效 JSON，已结束会话。')); void stopOwnProcess(this.child); return; }
      if (!object(response) || !this.pending || response.id !== this.pending.id ||
          ('result' in response) === ('error' in response)) {
        this.fail(new Error('桥接响应标识或结构不匹配，已结束会话。')); void stopOwnProcess(this.child); return;
      }
      const pending = this.pending;
      this.pending = undefined;
      clearTimeout(pending.timer);
      if ('error' in response) {
        const error = response.error;
        pending.reject(object(error) && typeof error.code === 'string' && typeof error.message === 'string'
          ? new BridgeError(error.code, error.message) : new Error('桥接返回了无效错误。'));
      } else pending.resolve(response.result);
    }
  }

  private fail(error: Error): void {
    const firstFailure = !this.failed;
    this.failed ??= error;
    this.fragments = [];
    this.responseBytes = 0;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(error);
      this.pending = undefined;
    }
    if (firstFailure) for (const listener of this.terminalListeners) listener(error);
  }

  dispose(): Promise<void> {
    return this.closing ??= Promise.resolve().then(() => this.close());
  }

  private async close(): Promise<void> {
    this.fail(new Error('会话已停止；未返回结果的操作可能已在设备执行，请检查手机。'));
    this.child.stdin.end();
    if (await this.waitForExit()) return;
    await stopOwnProcess(this.child);
    if (!await this.waitForExit()) throw new Error('本地桥接进程退出未确认，请检查会话日志。');
  }

  private async waitForExit(): Promise<boolean> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([this.exited.then(() => true),
        new Promise<boolean>(resolve => { timeout = setTimeout(() => resolve(false), 2500); })]);
    } finally { clearTimeout(timeout); }
  }
}
