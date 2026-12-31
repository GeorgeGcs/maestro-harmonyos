
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { isMain } from './is-main.mjs';
import { AgentClient, closeBridge, RequestTimeoutError } from '../examples/agent-client/client.mjs';

const exec = promisify(execFile);

const usage = [
  'node scripts/with-harmonyos-layout-rpc.mjs --cli-dir <installDist> --device <HDC target>',
  'For parallel tests, use --device id1,id2 and either a shared agent digest or comma-separated digests in device order.',
  'Add [--agent-sha256 <verified hash>] [--require-layout-rpc] -- <command> [arguments] to run a test with UITest RPC.',
  'For two independent devices, --parallel-preparation overlaps setup and release. The command runs once after both are ready.',
  'Use --timings <new JSON file> for phase durations. To repeat, use --repeat <2..100> --runs-dir <new directory> and {runDir} in the output argument.',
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

export function rpcTargets(raw, hashes, recover = false) {
  const ids = (raw ?? '').split(',').map(s => s.trim());
  const supplied = hashes?.split(',').map(s => s.trim().toLowerCase()) ?? [];
  if (ids.length > 16 || new Set(ids).size !== ids.length || ids.some(id => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(id)) ||
      (recover && ids.length !== 1) || (supplied.length > 1 && supplied.length !== ids.length) ||
      supplied.some(sha => !/^[a-f0-9]{64}$/.test(sha))) throw new Error(usage);
  return ids.map((deviceId, index) => ({ deviceId, sha: supplied.length > 1 ? supplied[index] : supplied[0] }));
}

// Some local x86_64 images expose the UI service on a fixed device loopback port.
// Treat missing headers or a competing bind as unknown, never as permission to connect.
export function emulatorListening(table) {
  const rows = table.trim().split(/\r?\n/).map(line => line.trim().split(/\s+/));
  if (rows[0].join(' ') !== 'Active Internet connections (only servers)' ||
      rows[1]?.join(' ') !== 'Proto Recv-Q Send-Q Local Address Foreign Address State' ||
      rows.slice(2).some(cols => cols.length !== 6 || !/^tcp6?$/.test(cols[0]) || !/^(?:LISTEN|ESTABLISHED|CLOSE_WAIT|LAST_ACK|FIN_WAIT[12]|TIME_WAIT|SYN_SENT|SYN_RECV|CLOSING)$/.test(cols[5]))) {
    throw new Error('The emulator TCP inventory could not be verified.');
  }
  const bindings = rows.slice(2).filter(cols => cols[3].endsWith(':8012') && cols[5] === 'LISTEN');
  if (!bindings.length) return false;
  if (bindings.length !== 1 || bindings[0][0] !== 'tcp' || bindings[0][3] !== '127.0.0.1:8012' ||
      bindings[0][4] !== '0.0.0.0:*') throw new Error('Ambiguous emulator UITest listener.');
  return true;
}

async function main() {
  const separator = process.argv.indexOf('--', 2);
  const { values } = parseArgs({
    args: process.argv.slice(2, separator < 0 ? undefined : separator),
    options: {
      'cli-dir': { type: 'string' }, device: { type: 'string' }, 'agent-sha256': { type: 'string' },
      'require-layout-rpc': { type: 'boolean' }, 'recover-preparation': { type: 'boolean' }, help: { type: 'boolean' },
      'parallel-preparation': { type: 'boolean' },
      timings: { type: 'string' }, repeat: { type: 'string' }, 'runs-dir': { type: 'string' },
    },
  });
  const command = separator < 0 ? [] : process.argv.slice(separator + 1);
  if (values.help) { console.log(usage); return 0; }
  const recovery = values['recover-preparation'];
  if (!values['cli-dir'] || (separator >= 0 && (!command.length || recovery))) throw new Error(usage);
  const repeated = values.repeat !== undefined;
  const runs = values['runs-dir'];
  if (repeated !== (runs !== undefined) || (repeated && (!runs || !/^(?:[2-9]|[1-9]\d|100)$/.test(values.repeat) ||
      !command.slice(1).some(v => v.includes('{runDir}')) || command[0].includes('{runDir}'))) ||
      values.timings === '' || (values.timings && !command.length)) throw new Error(usage);
  const repeat = Number(values.repeat ?? 1);
  const targets = rpcTargets(values.device, values['agent-sha256'], recovery);
  const parallel = values['parallel-preparation'];
  if (parallel && (targets.length !== 2 || !command.length || recovery)) throw new Error(usage);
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
  delete env.MAESTRO_HARMONYOS_LAYOUT_RPC_EMULATORS;
  if (values['require-layout-rpc']) env.MAESTRO_HARMONYOS_LAYOUT_RPC_REQUIRED = 'true';

  if (repeated) await mkdir(runs);
  const timing = values.timings || (repeated && path.join(runs, 'timings.json'));
  const file = timing ? await open(timing, 'wx', 0o600) : null;
  const clock = performance.now();
  const events = [];
  let round = 1;
  async function phase(name, task, device) {
    if (!file) return task();
    const start = performance.now();
    const event = { round, name, device, offsetMs: Math.round(start - clock) };
    events.push(event);
    try {
      const value = await task();
      event.completed = true;
      if (typeof value === 'number') event.exitCode = value;
      return value;
    } finally {
      event.durationMs = Math.round(performance.now() - start);
      event.completed ??= false;
    }
  }
  const cancellation = new AbortController();
  const interrupt = () => cancellation.abort('SIGINT');
  const terminate = () => cancellation.abort('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  const inspect = separator < 0 && !recovery;
  const cancelled = () => cancellation.signal.reason === 'SIGTERM' ? 143 : 130;
  const reports = [];
  let invocation = command;
  // Reuse the read-only bridge process. Each observation still rechecks HDC and the durable lock.
  let observer;
  async function observe(deviceId) {
    const coldStart = !observer;
    observer ??= AgentClient.spawn(java, ['-Dfile.encoding=UTF-8', '-classpath', path.join(library, '*'),
      'maestro.cli.AppKt', '--platform', 'harmonyos', 'harmonyos-bridge'], { env, requestTimeoutMs: 15_000 });
    const connection = observer;
    try {
      // The first read includes JVM and class-path startup. Keep the normal bound for
      // later reads, in particular the device release checks during teardown.
      return (await connection.request('agent.preflight', { deviceId, commands: ['tapOn'] },
        { timeoutMs: coldStart ? 30_000 : 15_000 })).data;
    } catch (error) {
      // Two devices can be awaiting the same observer. Only its first failure owns teardown.
      if (observer === connection) {
        observer = undefined;
        const { problem } = await closeBridge(connection);
        if (problem) console.error(problem.code + ': ' + problem.message);
      }
      if (error instanceof RequestTimeoutError) {
        throw new Error('Timed out reading the device lock and RPC listener. Their state is unknown.', { cause: error });
      }
      throw error;
    }
  }
  // Nest per-target preparations around one process. Leases are non-blocking. If a later target
  // is unavailable, prior preparations unwind in reverse order without ever dispatching the test.
  async function enter(index) {
    if (cancellation.signal.aborted) return cancelled();
    if (index === targets.length) return phase('command', () => runLayoutCommand(invocation, env, cancellation.signal));
    return withLayoutTarget(targets[index], { observe, env, hdc, recovery, signal: cancellation.signal,
      phase: (name, task) => phase(name, task, index + 1) },
      () => enter(index + 1));
  }
  // Only HDC work overlaps. Use a single outstanding query on the bridge, so a
  // timeout and respawn cannot affect another device's in-flight observation.
  let lastQuery = Promise.resolve();
  function observeInOrder(deviceId) {
    const reading = lastQuery.then(() => observe(deviceId));
    lastQuery = reading.then(() => {}, () => {});
    return reading;
  }
  async function enterPair() {
    const environments = targets.map(() => ({ ...env }));
    return withPreparedPair((index, ready) =>
      withLayoutTarget(targets[index], { observe: observeInOrder, env: environments[index], hdc,
        signal: cancellation.signal, phase: (name, task) => phase(name, task, index + 1) }, ready),
      () => {
        const commandEnv = { ...env };
        const identities = environments.map(e => e.MAESTRO_HARMONYOS_LAYOUT_RPC_EMULATORS).filter(Boolean);
        if (identities.length) commandEnv.MAESTRO_HARMONYOS_LAYOUT_RPC_EMULATORS = identities.join(',');
        return phase('command', () => runLayoutCommand(invocation, commandEnv, cancellation.signal));
      });
  }
  let code = 1, failure;
  try {
    if (inspect) {
      for (const target of targets) {
        if (cancellation.signal.aborted) break;
        reports.push(await withLayoutTarget(target, { observe, env, hdc, inspect: true }));
      }
      code = cancellation.signal.aborted ? cancelled() : 0;
    } else {
      for (let i = 1; i <= repeat; i++) {
        round = i;
        if (cancellation.signal.aborted) { code = cancelled(); break; }
        if (repeated) {
          const directory = path.resolve(runs, 'run-' + String(i).padStart(3, '0'));
          await mkdir(directory);
          invocation = command.map(value => value.replaceAll('{runDir}', () => directory));
        }
        // Reuse only the read-only observer. Every command gets fresh leases, preflight
        // results, daemon identities, forwarding, device sessions and output paths.
        code = await phase('round', parallel ? enterPair : () => enter(0));
        if (code !== 0) break;
      }
    }
  } catch (error) {
    failure = error;
    code = 1;
  } finally {
    if (observer) {
      const { problem } = await phase('observerClose', () => closeBridge(observer));
      if (problem) {
        console.error(problem.code + ': ' + problem.message);
        if (!code) code = 1;
      }
    }
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    if (cancellation.signal.aborted) code = cancelled();
    if (file) {
      try {
        await file.writeFile(JSON.stringify({ schemaVersion: 1, devices: targets.length, planned: repeat,
          elapsedMs: Math.round(performance.now() - clock), exitCode: code, events }, null, 2) + '\n');
      } catch (error) {
        console.error('Cannot save timings: ' + error.message);
        if (!code) code = 1;
      } finally { await file.close(); }
    }
  }
  if (failure) throw failure;
  if (inspect && !code) console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
  return code;
}

// HDC may report exit 0 even when sha256sum printed an error on the device.
export function verifyAgentDigest(output, expected) {
  const record = output.trim();
  if (/^sha256sum:\s*\/data\/local\/tmp\/agent\.so:\s*No such file or directory$/i.test(record)) {
    throw new Error('UITest agent.so is missing on the selected device. Prepare the matching official test component or run without the RPC wrapper.');
  }
  const digest = /^([0-9a-f]{64})[ \t]+\*?\/data\/local\/tmp\/agent\.so$/.exec(record);
  if (!digest) throw new Error('Could not read the UITest agent checksum. Check HDC, sha256sum and component access.');
  if (digest[1] !== expected) throw new Error('The installed UITest agent hash differs from the expected official agent hash.');
}

// Await every read even after a failure so no subprocess outlives its lease.
export async function readInventory(reads) {
  const results = await Promise.allSettled(reads.map(read => Promise.resolve().then(read)));
  const failed = results.find(r => r.status === 'rejected');
  if (failed) throw failed.reason;
  return results.map(r => r.value);
}

// Each preparation keeps its own lease until the shared command settles. An
// early return (including cancellation) releases a waiting peer without running
// the command. Afterwards wait for *both* cleanups, even if one of them fails.
export async function withPreparedPair(prepare, command) {
  const barrier = Promise.withResolvers();
  let ready = 0;
  const results = await Promise.allSettled([0, 1].map(async index => {
    let arrived = false;
    try {
      return await prepare(index, () => {
        if (arrived) throw new Error('RPC preparation signalled readiness twice.');
        arrived = true;
        if (++ready === 2) barrier.resolve(Promise.resolve().then(command));
        return barrier.promise;
      });
    } finally {
      if (!arrived) barrier.resolve(1);
    }
  }));
  const failures = [...new Set(results.filter(r => r.status === 'rejected').map(r => r.reason))];
  if (failures.length > 1) throw new AggregateError(failures, failures.map(e => e.message).join('\n'));
  if (failures.length) throw failures[0];
  return results[0].value || results[1].value;
}

function parseDaemons(output) {
  const rows = output.trim().split(/\r?\n/);
  if (!/^PID\s+ARGS\s*$/.test(rows[0])) throw new Error('UITest process inventory could not be verified.');
  return rows.slice(1).map(line => line.trim().match(/^(\d+)\s+(?:\/system\/bin\/)?uitest\s+start-daemon(?:\s+(.*))?$/))
    .filter(Boolean).map(match => ({ pid: match[1], args: match[2] }));
}

function startTime(output, pid) {
  const stat = output.trim().match(/^(\d+) \(.*\) (.*)$/);
  const started = stat?.[2].split(/\s+/)[19];
  if (stat?.[1] !== pid || !/^\d+$/.test(started ?? '')) throw new Error('UITest process start time could not be verified.');
  return started;
}

// Keep each before/after ownership fence fresh. Only combine ps and stat within a single fence.
// A missing process after TERM is normal. Never treat a mismatched PID or start time as our daemon.
export async function ownsDaemon(shell, owned) {
  if (!owned) return false;
  if (!/^[1-9]\d{0,9}$/.test(owned.pid) || !/^\d+$/.test(owned.started) || owned.args !== 'singleness') {
    throw new Error('Invalid UITest process identity.');
  }
  const marker = 'MAESTRO_STAT_' + randomUUID();
  const command = `ps -A -o PID,ARGS && printf '\\n${marker}\\n' && { cat /proc/${owned.pid}/stat 2>/dev/null || :; }`;
  const parts = (await shell(command)).replaceAll('\r\n', '\n').split('\n' + marker + '\n');
  if (parts.length !== 2) throw new Error('Incomplete UITest ownership observation.');
  const rows = parseDaemons(parts[0]);
  if (!rows.some(row => row.pid === owned.pid && row.args === owned.args)) return false;
  return startTime(parts[1], owned.pid) === owned.started;
}

async function withLayoutTarget({ deviceId, sha }, { observe, env, hdc, signal, recovery, inspect, phase }, proceed) {
  const preflight = (name = 'releaseCheck') => phase(name, () => observe(deviceId));

  async function hdcOutput(args) {
    try {
      const result = await exec(hdc, args, { encoding: 'utf8', windowsHide: true, timeout: 7_000, maxBuffer: 4 * 1024 * 1024 });
      return result.stdout;
    } catch (error) {
      throw new Error('HDC ' + (args[0] === '-t' ? args[2] : args[0]) + ' failed: ' + (error.stderr?.trim() || error.code || 'unknown'));
    }
  }
  const shell = (...args) => hdcOutput(['-t', deviceId, 'shell', ...args]);
  const forwards = async () => (await hdcOutput(['fport', 'ls'])).split(/\r?\n/).map(line => line.trim())
    .filter(line => line.split(/\s+/, 1)[0] === deviceId).sort().join('\n');
  const daemonRows = async () => parseDaemons(await shell('ps', '-A', '-o', 'PID,ARGS'));
  const identityOf = async pid => startTime(await shell('cat', `/proc/${pid}/stat`), pid);
  const hasListener = async () => {
    const lines = (await shell('cat', '/proc/net/unix')).trim().split(/\r?\n/);
    if (!/^Num\s+RefCount\s+/.test(lines[0])) throw new Error('UITest socket inventory could not be verified.');
    return lines.slice(1).some(line => {
      const fields = line.trim().split(/\s+/);
      return fields.length === 8 && (parseInt(fields[3], 16) & 0x10000) !== 0
        && parseInt(fields[4], 16) === 1 && fields[7] === '@uitest_socket';
    });
  };

  const lock = data => data.checks.find(check => check.name === 'deviceLock')?.code;
  const listener = data => data.checks.find(check => check.name === 'layoutRpcListener')?.code;
  if (inspect) {
    const status = await observe(deviceId);
    const listener = status.checks.find(check => check.name === 'layoutRpcListener');
    if (!listener) throw new Error('The CLI does not expose the layout RPC listener check.');
    return { deviceId, listener, lock: status.checks.find(check => check.name === 'deviceLock') };
  }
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
  let dispatchError;
  async function dispatch() {
    try { return await proceed(); }
    catch (error) {
      // Even if a sibling failed preparation, verify this device independently before releasing its marker.
      dispatchError = error;
      return 1;
    }
  }
  try {
    const existing = await markerInfo(preparationPath);
    if (existing && !recovery) throw new Error(`Retained RPC preparation at ${preparationPath}. Verify the former command stopped, then use --recover-preparation.`);
    if (!existing && recovery) { console.log('No RPC preparation marker to recover.'); return 0; }
    const current = await preflight('preflight');
    if (signal.aborted) return signal.reason === 'SIGTERM' ? 143 : 130;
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
      exit = await dispatch();
      const after = await preflight();
      if (lock(after) !== 'DEVICE_LOCK_AVAILABLE' || listener(after) !== state) {
        throw new Error('The wrapped command exited without confirming the original device and listener state.');
      }
    } else {
      if (!sha) throw new Error('No UITest listener. Provide --agent-sha256 for the installed, verified test agent.');
      exit = await withPreparedAgent();
    }
    clean = true;
    if (dispatchError) throw dispatchError;
    return exit;
  } finally {
    try {
      if (recorded && clean) await unlink(preparationPath);
    } finally {
      await releasePreparation();
    }
  }

  async function withPreparedAgent() {
    const local = /^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(deviceId) && Number(deviceId.slice(10)) <= 65535;
    const [running, listening, digest, arch, originalForwards] = await phase('inventory', () => readInventory([
      daemonRows, hasListener, () => shell('sha256sum', '/data/local/tmp/agent.so'),
      () => local ? shell('uname', '-m') : '', forwards,
    ]));
    if (running.length || listening) {
      throw new Error('Starting a test agent requires an available device with no existing UITest daemon or listener.');
    }
    verifyAgentDigest(digest, sha);
    const emulator = local && arch.trim() === 'x86_64';
    const hasEmulatorListener = async () => emulator && emulatorListening(await shell('netstat', '-ltn'));
    if (await hasEmulatorListener()) throw new Error('The emulator UITest port was already occupied before preparation.');
    if (signal.aborted) return signal.reason === 'SIGTERM' ? 143 : 130;
    await recordDispatch();
    let owned;
    let code = 1;
    let prepared = false;
    const prior = env.MAESTRO_HARMONYOS_LAYOUT_RPC_EMULATORS;
    const stillOwned = () => phase('ownerCheck', () => ownsDaemon(shell, owned));
    async function start() {
      await shell('/system/bin/uitest', 'start-daemon', 'singleness');
      for (let attempt = 0; attempt < 16; attempt++) {
        const rows = await daemonRows();
        if (rows.length > 1) throw new Error('UITest daemon ownership is ambiguous.');
        if (rows.length === 1 && rows[0].args === 'singleness' && !owned) {
          owned = { ...rows[0], started: await identityOf(rows[0].pid) };
        }
        if (owned && rows[0]?.pid === owned.pid) {
          const [unix, tcp] = await phase('listenerCheck', () => readInventory([hasListener, hasEmulatorListener]));
          if (unix && tcp) throw new Error('The UITest transport is ambiguous.');
          if (unix || tcp) {
            if (!await stillOwned()) throw new Error('UITest daemon changed while preparing the transport.');
            if (tcp) env.MAESTRO_HARMONYOS_LAYOUT_RPC_EMULATORS =
              [prior, [deviceId, owned.pid, owned.started].join('/')].filter(Boolean).join(',');
            prepared = true;
            break;
          }
        }
        if (signal.aborted && owned) break;
        await pause(300);
      }
      if (!prepared) throw new Error('The test agent did not open an owned UITest listener.');
    }
    async function stop() {
      if (prior) env.MAESTRO_HARMONYOS_LAYOUT_RPC_EMULATORS = prior;
      else delete env.MAESTRO_HARMONYOS_LAYOUT_RPC_EMULATORS;
      const stopping = await stillOwned();
      if (stopping) {
        if (lock(await preflight()) !== 'DEVICE_LOCK_AVAILABLE') {
          throw new Error('The test session has no release confirmation. The UITest test daemon was preserved for recovery.');
        }
        if (!await stillOwned()) throw new Error('The UITest daemon changed while confirming release.');
        await shell('kill', '-TERM', owned.pid);
        const deadline = performance.now() + 500;
        await pause(60);
        if (await stillOwned()) {
          await pause(Math.max(0, deadline - performance.now()));
          if (await stillOwned()) await shell('kill', '-KILL', owned.pid);
        }
      }
      for (let attempt = 0; ; attempt++) {
        const [rows, unix, tcp, current] = await phase('exitInventory',
          () => readInventory([daemonRows, hasListener, hasEmulatorListener, forwards]));
        if (!rows.length && !unix && !tcp && current === originalForwards) break;
        if (!stopping || attempt >= 12 || current !== originalForwards ||
            rows.some(row => row.pid !== owned.pid || row.args !== owned.args)) {
          throw new Error('The UITest daemon or HDC forward inventory did not return to its initial state.');
        }
        await pause(250);
      }
      if (!stopping && lock(await preflight()) !== 'DEVICE_LOCK_AVAILABLE') {
        throw new Error('The test session has no release confirmation.');
      }
      // A failed startup with confirmed owner shutdown does not strand the host marker.
      if (stopping) clean = true;
      console.error('UITest test daemon and HDC forward cleanup confirmed.');
    }
    try {
      await phase('agentStart', start);
      code = await dispatch();
    } finally {
      await phase('agentStop', stop);
    }
    return signal.aborted ? (signal.reason === 'SIGTERM' ? 143 : 130) : code;
  }
}
