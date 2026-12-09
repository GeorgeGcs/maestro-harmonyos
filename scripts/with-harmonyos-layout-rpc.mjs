
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { isMain } from './is-main.mjs';
import { AgentClient } from '../examples/agent-client/client.mjs';

const usage = [
  'node scripts/with-harmonyos-layout-rpc.mjs --cli-dir <installDist> --device <HDC target>',
  'Add [--agent-sha256 <verified hash>] [--require-layout-rpc] -- <command> [arguments] to run a test with UITest RPC.',
  'After confirming the former wrapper and its command are stopped, use --recover-preparation to archive a retained host marker.',
].join('\n');

if (isMain(import.meta)) {
  try { process.exitCode = await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

export async function runLayoutCommand(command, env, signal, graceMs = 5000) {
  const interruptedExit = () => signal.reason === 'SIGTERM' ? 143 : 130;
  if (signal.aborted) return interruptedExit();
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { env, shell: false, stdio: 'inherit' });
    let escalation;
    const interrupt = () => {
      child.kill(signal.reason);
      escalation = setTimeout(() => child.kill('SIGKILL'), graceMs);
    };
    const dispose = () => {
      clearTimeout(escalation);
      signal.removeEventListener('abort', interrupt);
    };
    signal.addEventListener('abort', interrupt, { once: true });
    child.once('error', error => { dispose(); reject(error); });
    child.once('close', exit => { dispose(); resolve(signal.aborted ? interruptedExit() : (exit ?? 1)); });
  });
}

async function holdPreparation(key) {
  // Windows named pipes and Linux abstract sockets are removed by the OS on process exit.
  // macOS uses a loopback-only port. A collision stops preparation before any device action.
  const endpoint = process.platform === 'win32' ? { path: `\\\\.\\pipe\\maestro-harmonyos-rpc-${key}` }
    : process.platform === 'linux' ? { path: `\0maestro-harmonyos-rpc-${key}` }
      : { host: '127.0.0.1', port: 16384 + Number.parseInt(key.slice(0, 4), 16) % 32768 };
  const server = createServer(connection => connection.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ ...endpoint, exclusive: true }, resolve);
  }).catch(error => {
    if (error.code !== 'EADDRINUSE') throw error;
    throw new Error('Another RPC preparation or command holds this host lease.');
  });
  return () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function markerInfo(file) {
  return lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined; });
}

async function archivePreparation(file, found, deviceId) {
  if (!found.isFile() || found.size > 4096) throw new Error('Invalid RPC preparation marker; it was preserved.');
  const content = await readFile(file, 'utf8');
  if (content) {
    let marker;
    try { marker = JSON.parse(content); }
    catch { throw new Error('Invalid RPC preparation marker; it was preserved.'); }
    if (marker?.deviceId !== deviceId || !Number.isSafeInteger(marker.pid) || marker.pid < 1) {
      throw new Error('The RPC preparation marker belongs to an unknown owner.');
    }
    let alive = true;
    try { process.kill(marker.pid, 0); }
    catch (error) {
      if (error.code !== 'ESRCH') throw error;
      alive = false;
    }
    if (alive) throw new Error('The RPC preparation owner is still running or its PID was reused.');
  }
  const current = await markerInfo(file);
  if (!current || current.ino !== found.ino || current.dev !== found.dev || current.mtimeMs !== found.mtimeMs || current.size !== found.size) {
    throw new Error('The RPC preparation marker changed during recovery.');
  }
  const archive = `${file}.recovered-${randomUUID()}`;
  await rename(file, archive);
  return archive;
}

async function main() {
  const separator = process.argv.indexOf('--', 2);
  const { values } = parseArgs({
    args: process.argv.slice(2, separator < 0 ? undefined : separator),
    options: {
      'cli-dir': { type: 'string' }, device: { type: 'string' }, 'agent-sha256': { type: 'string' },
      'require-layout-rpc': { type: 'boolean' }, 'recover-preparation': { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  const command = separator < 0 ? [] : process.argv.slice(separator + 1);
  if (values.help) { console.log(usage); return 0; }
  const deviceId = values.device;
  if (!values['cli-dir'] || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(deviceId ?? '')) throw new Error(usage);
  const library = path.join(path.resolve(values['cli-dir']), 'lib');
  if (!(await stat(library)).isDirectory()) throw new Error('CLI installation must contain a lib directory.');
  const java = process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
    : 'java';
  const hdc = process.env.MAESTRO_HARMONYOS_HDC || 'hdc';
  const env = { ...process.env, MAESTRO_HARMONYOS_LAYOUT_RPC_AUTO: 'true',
    MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true' };
  delete env.MAESTRO_HARMONYOS_LAYOUT_RPC_PORT;
  delete env.MAESTRO_HARMONYOS_LAYOUT_RPC_DEVICE;
  if (values['require-layout-rpc']) env.MAESTRO_HARMONYOS_LAYOUT_RPC_REQUIRED = 'true';

  async function preflight() {
    const client = AgentClient.spawn(java, ['-Dfile.encoding=UTF-8', '-classpath', path.join(library, '*'),
      'maestro.cli.AppKt', '--platform', 'harmonyos', 'harmonyos-bridge'], { env, requestTimeoutMs: 15_000 });
    try {
      return (await client.request('agent.preflight', { deviceId, commands: ['tapOn'] })).data;
    } finally {
      await client.close();
    }
  }

  function hdcOutput(args) {
    const result = spawnSync(hdc, args, { encoding: 'utf8', windowsHide: true, timeout: 7_000, maxBuffer: 4 * 1024 * 1024 });
    if (result.error || result.status !== 0) {
      throw new Error(`HDC ${args[0] === '-t' ? args[2] : args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
    }
    return result.stdout;
  }
  const shell = (...args) => hdcOutput(['-t', deviceId, 'shell', ...args]);
  const forwards = () => hdcOutput(['fport', 'ls']).split(/\r?\n/).map(line => line.trim())
    .filter(line => line.split(/\s+/, 1)[0] === deviceId).sort().join('\n');
  const daemonRows = () => {
    const rows = shell('ps', '-A', '-o', 'PID,ARGS').trim().split(/\r?\n/);
    if (!/^PID\s+ARGS\s*$/.test(rows[0])) throw new Error('UITest process inventory could not be verified.');
    return rows.slice(1).map(line => line.trim().match(/^(\d+)\s+(?:\/system\/bin\/)?uitest\s+start-daemon(?:\s+(.*))?$/))
      .filter(Boolean).map(match => ({ pid: match[1], args: match[2] }));
  };
  const identityOf = pid => {
    const fields = shell('cat', `/proc/${pid}/stat`).trim().match(/^\d+ \(.*\) (.*)$/)?.[1].split(/\s+/);
    const started = fields?.[19];
    if (!/^\d+$/.test(started ?? '')) throw new Error('UITest process start time could not be verified.');
    return started;
  };
  const hasListener = () => {
    const lines = shell('cat', '/proc/net/unix').trim().split(/\r?\n/);
    if (!/^Num\s+RefCount\s+/.test(lines[0])) throw new Error('UITest socket inventory could not be verified.');
    return lines.slice(1).some(line => {
      const fields = line.trim().split(/\s+/);
      return fields.length === 8 && (parseInt(fields[3], 16) & 0x10000) !== 0
        && parseInt(fields[4], 16) === 1 && fields[7] === '@uitest_socket';
    });
  };

  const lock = data => data.checks.find(check => check.name === 'deviceLock')?.code;
  const listener = data => data.checks.find(check => check.name === 'layoutRpcListener')?.code;
  const recovery = values['recover-preparation'];
  if (recovery && separator >= 0) throw new Error(usage);
  if (!recovery && command.length === 0 && separator < 0) {
    const status = await preflight();
    const listener = status.checks.find(check => check.name === 'layoutRpcListener');
    if (!listener) throw new Error('The CLI does not expose the layout RPC listener check.');
    console.log(JSON.stringify({ deviceId, listener, lock: status.checks.find(check => check.name === 'deviceLock') }, null, 2));
    return 0;
  }
  const sha = values['agent-sha256']?.toLowerCase();
  if ((!recovery && !command.length) || (sha !== undefined && !/^[a-f0-9]{64}$/.test(sha))) throw new Error(usage);
  const lockKey = createHash('sha256').update(deviceId).digest('hex');
  const preparationPath = path.join(tmpdir(), `maestro-harmonyos-rpc-${lockKey}.lock`);
  const releasePreparation = await holdPreparation(lockKey);
  let recorded = false;
  let clean = false;
  async function recordDispatch() {
    // Read-only preflight leaves no marker. Persist the fence before dispatching
    // a command or starting a daemon, even if the wrapper is hard-terminated.
    const marker = await open(preparationPath, 'wx', 0o600);
    try {
      await marker.writeFile(JSON.stringify({ deviceId, pid: process.pid }));
      await marker.sync();
      recorded = true;
    } finally { await marker.close(); }
  }
  const cancellation = new AbortController();
  const interrupt = () => cancellation.abort('SIGINT');
  const terminate = () => cancellation.abort('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  try {
    const existing = await markerInfo(preparationPath);
    if (existing && !recovery) throw new Error(`Retained RPC preparation at ${preparationPath}. Verify the former command stopped, then use --recover-preparation.`);
    if (!existing && recovery) { console.log('No RPC preparation marker to recover.'); return 0; }
    const current = await preflight();
    if (cancellation.signal.aborted) return cancellation.signal.reason === 'SIGTERM' ? 143 : 130;
    const state = listener(current);
    if (lock(current) !== 'DEVICE_LOCK_AVAILABLE') throw new Error('The device is unavailable for an RPC test.');
    if (state !== 'UITEST_RPC_LISTENER_PRESENT' && state !== 'UITEST_RPC_LISTENER_MISSING') {
      throw new Error('The UITest listener state could not be verified.');
    }
    if (recovery) {
      console.log(`Archived RPC preparation marker: ${await archivePreparation(preparationPath, existing, deviceId)}`);
      return 0;
    }
    let exit;
    if (state === 'UITEST_RPC_LISTENER_PRESENT') {
      await recordDispatch();
      exit = await runLayoutCommand(command, env, cancellation.signal);
      const after = await preflight();
      if (lock(after) !== 'DEVICE_LOCK_AVAILABLE' || listener(after) !== state) {
        throw new Error('The wrapped command exited without confirming the original device and listener state.');
      }
    } else {
      if (!sha) throw new Error('No UITest listener. Provide --agent-sha256 for the installed, verified test agent.');
      exit = await withPreparedAgent();
    }
    clean = true;
    return exit;
  } finally {
    try {
      if (recorded && clean) await unlink(preparationPath);
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      await releasePreparation();
    }
  }

  async function withPreparedAgent() {
    if (daemonRows().length || hasListener()) {
      throw new Error('Starting a test agent requires an available device with no existing UITest daemon or listener.');
    }
    if (shell('sha256sum', '/data/local/tmp/agent.so').trim().split(/\s+/, 1)[0] !== sha) {
      throw new Error('The installed UITest agent hash differs from the expected official agent hash.');
    }
    const originalForwards = forwards();
    await recordDispatch();
    let owned;
    let code = 1;
    try {
      shell('/system/bin/uitest', 'start-daemon', 'singleness');
      for (let attempt = 0; attempt < 16; attempt++) {
        const rows = daemonRows();
        if (rows.length > 1) throw new Error('UITest daemon ownership is ambiguous.');
        if (rows.length === 1 && rows[0].args === 'singleness' && !owned) {
          owned = { ...rows[0], started: identityOf(rows[0].pid) };
        }
        if (owned && rows[0]?.pid === owned.pid && hasListener()) break;
        await pause(300);
      }
      if (!owned || !hasListener()) throw new Error('The test agent did not open an owned UITest listener.');
      code = await runLayoutCommand(command, env, cancellation.signal);
    } finally {
      const stillOwned = () => owned && daemonRows().some(row => row.pid === owned.pid && row.args === owned.args)
        && identityOf(owned.pid) === owned.started;
      if (stillOwned()) {
        if (lock(await preflight()) !== 'DEVICE_LOCK_AVAILABLE') {
          throw new Error('The test session has no release confirmation. The UITest test daemon was preserved for recovery.');
        }
        shell('kill', '-TERM', owned.pid);
        await pause(500);
        if (stillOwned()) shell('kill', '-KILL', owned.pid);
        for (let attempt = 0; attempt < 12 && (stillOwned() || hasListener()); attempt++) await pause(250);
      }
      if (daemonRows().length || hasListener() || forwards() !== originalForwards) {
        throw new Error('The UITest daemon or HDC forward inventory did not return to its initial state.');
      }
      console.error('UITest test daemon and HDC forward cleanup confirmed.');
    }
    return cancellation.signal.aborted ? (cancellation.signal.reason === 'SIGTERM' ? 143 : 130) : code;
  }
}
