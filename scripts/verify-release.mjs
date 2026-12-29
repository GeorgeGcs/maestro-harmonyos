import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { isMain } from './is-main.mjs';
import { noLinks, uniqueJson } from './validation/io.mjs';

const sources = new Map([
  ['github', 'https://github.com/GeorgeGcs/maestro-harmonyos'],
  ['atomgit', 'https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos'],
]);
const digest = /^[a-f0-9]{64}$/;
const usage = 'node scripts/verify-release.mjs --tag vX.Y.Z (--provider github|atomgit [--save-to new-folder] [--segmented] [--timeout-seconds 1..7200] | --directory folder) [--checksums-sha256 <trusted hash>] [--commit <40 hex>]';
const MiB = 1024 * 1024;

async function download(url, request, signal, range) {
  // No ambient API token. Never include a signed redirect URL in a receipt or diagnostic.
  const headers = { 'Accept-Encoding': 'identity', 'User-Agent': 'Maestro-HarmonyOS-Release-Check' };
  if (range) headers.Range = 'bytes=' + range.start + '-' + range.end;
  for (let i = 0; i < 6; i++) {
    const response = await request(url, { signal, redirect: 'manual', credentials: 'omit', headers });
    if (response.status === 200 && response.body && !range) return { url, body: response.body };
    if (range && response.status === 206 && response.body) {
      const expected = 'bytes ' + range.start + '-' + range.end + '/' + range.size;
      if (response.headers.get('content-range') === expected) return { url, body: response.body };
      await response.body.cancel();
      throw new Error('Unexpected Content-Range');
    }
    await response.body?.cancel();
    if (range && response.status === 200) throw new Error('Server ignored Range. Retry without --segmented.');
    if (![301, 302, 303, 307, 308].includes(response.status)) throw new Error('HTTP ' + response.status);
    const location = response.headers.get('location');
    if (!location) throw new Error('Missing redirect location');
    url = new URL(location, url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('Invalid release redirect');
  }
  throw new Error('Too many redirects');
}

// Buffer one small attachment or a single 4 MiB block before publishing it.
// When a stream fails, neither the digest nor the file contains the partial block.
async function* attachment(url, request, limit, size, segmented, signal) {
  if (!segmented) {
    yield* (await download(url, request, signal)).body;
    return;
  }
  const block = 4 * MiB;
  const ranged = size > block;
  let next = url;
  for (let start = 0; start < limit; start += block) {
    const end = Math.min(start + block, limit) - 1;
    const range = ranged ? { start, end, size } : undefined;
    const length = end - start + 1;
    let data;
    for (let attempt = 0; ; attempt++) {
      const budget = AbortSignal.timeout(90_000);
      try {
        const response = await download(next, request, AbortSignal.any([signal, budget]), range);
        next = response.url;
        const chunks = [];
        let count = 0;
        for await (const chunk of response.body) {
          count += chunk.length;
          if (count > length) throw new Error(ranged ? 'Range exceeds requested size' : 'Attachment too large');
          chunks.push(chunk);
        }
        if (size && count !== length) throw new Error('Truncated release range');
        data = Buffer.concat(chunks);
        break;
      } catch (error) {
        const transient = budget.aborted || error.message === 'Truncated release range' ||
          ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
            'UND_ERR_BODY_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'].includes(error.cause?.code ?? error.code);
        if (!transient || signal.aborted || attempt >= 2) throw error;
        next = url;
        await delay(500 * (attempt + 1), undefined, { signal });
      }
    }
    yield data;
  }
}

function parseChecksums(content, names) {
  const result = new Map();
  for (const line of content.trimEnd().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64}) [ *]([A-Za-z0-9._-]+)$/.exec(line);
    if (!match || !names.includes(match[2]) || result.has(match[2])) throw new Error('Unexpected or duplicate checksum entry');
    result.set(match[2], match[1]);
  }
  if (result.size !== names.length) throw new Error('Incomplete SHA256SUMS');
  return result;
}

export async function verifyRelease({ tag, provider, directory, commit, segmented = false, 'save-to': saveTo, 'checksums-sha256': pinned,
  'timeout-seconds': timeout }, request = fetch) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || (provider === undefined) === (directory === undefined) ||
      (provider !== undefined && !sources.has(provider)) || directory === '' || typeof segmented !== 'boolean' ||
      (segmented && !provider) ||
      (timeout !== undefined && (!provider || typeof timeout !== 'string' || !/^[1-9]\d{0,3}$/.test(timeout) || Number(timeout) > 7200)) ||
      (saveTo !== undefined && (!provider || !saveTo)) || (pinned !== undefined && !digest.test(pinned)) ||
      (commit !== undefined && !/^[0-9a-f]{40}$/.test(commit))) throw new Error(usage);
  const payloads = ['maestro-harmonyos-recorder-' + tag.slice(1) + '.vsix',
    'maestro-harmonyos-cli-' + tag + '-windows.zip', 'maestro-harmonyos-portable-' + tag + '-windows.zip'];
  const expected = ['release-manifest.json', 'RELEASE-NOTES.md', ...payloads];
  const files = [];
  if (saveTo) {
    await noLinks(saveTo);
    await mkdir(saveTo); // Deliberately exclusive. Never replace an existing download.
  }
  async function read(name, limit, hash, keepContents = false, size) {
    const source = directory ? path.join(directory, name) : sources.get(provider) + '/releases/download/' + tag + '/' + name;
    const temporary = saveTo && path.join(saveTo, name + '.part');
    const deadline = provider ? AbortSignal.timeout(Number(timeout ?? 900) * 1000) : null;
    let owned;
    try {
      if (directory) {
        await noLinks(source);
        if (!(await lstat(source)).isFile()) throw new Error('Expected a regular file');
      }
      const input = directory ? createReadStream(source) : attachment(new URL(source), request, limit, size, segmented, deadline);
      const bytes = [];
      let length = 0;
      const h = createHash('sha256');
      // Establish ownership before the first request. Even an immediate HTTP
      // error must close and remove our own partial file on Windows.
      if (temporary) owned = await open(temporary, 'wx', 0o600);
      const dest = owned ? owned.createWriteStream() : new Writable({ write(_chunk, _encoding, cb) { cb(); } });
      await pipeline(input, async function* (stream) {
        for await (const chunk of stream) {
          length += chunk.length;
          if (length > limit) throw new Error('Attachment too large');
          h.update(chunk);
          if (keepContents) bytes.push(chunk);
          yield chunk;
        }
      }, dest);
      const sha256 = h.digest('hex');
      if (!length || (size !== undefined && size !== length)) throw new Error('Attachment size mismatch');
      if (hash && sha256 !== hash) throw new Error('SHA-256 mismatch');
      if (temporary) await rename(temporary, path.join(saveTo, name));
      files.push({ name, bytes: length, sha256 });
      return Buffer.concat(bytes);
    } catch (error) {
      if (owned) {
        await owned.close();
        await unlink(temporary).catch(e => { if (e.code !== 'ENOENT') throw e; });
      }
      if (deadline?.aborted) throw new Error(name + ': attachment timed out. Check your connection or increase --timeout-seconds.');
      const reason = /https?:|[?]/i.test(error.message) ? 'Download failed' : error.message;
      throw new Error(name + ': ' + reason);
    }
  }
  const listing = await read('SHA256SUMS', 16 * 1024, pinned, true);
  const sums = parseChecksums(new TextDecoder('utf-8', { fatal: true }).decode(listing), expected);
  const metadata = await read(expected[0], 4 * MiB, sums.get(expected[0]), true);
  let manifest;
  try { manifest = uniqueJson(metadata); }
  catch { throw new Error('Invalid or ambiguous release-manifest.json'); }
  if (manifest?.schemaVersion !== 1 || manifest.version !== tag || !/^[0-9a-f]{40}$/.test(manifest.sourceCommit) ||
      (commit && manifest.sourceCommit !== commit) || !Array.isArray(manifest.payloads) || manifest.payloads.length !== 3) {
    throw new Error('Release identity mismatch');
  }
  for (const name of payloads) {
    const entry = manifest.payloads.find(p => p?.name === name);
    if (!entry || entry.sha256 !== sums.get(name) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1 || entry.bytes > 1024 * MiB) {
      throw new Error('Invalid payload in release-manifest.json: ' + name);
    }
  }
  await read(expected[1], 4 * MiB, sums.get(expected[1]));
  for (const name of payloads) {
    const entry = manifest.payloads.find(p => p.name === name);
    await read(name, entry.bytes, entry.sha256, false, entry.bytes);
  }
  return { schemaVersion: 1, tag, source: provider ?? 'local', sourceCommit: manifest.sourceCommit,
    checksumsPinned: Boolean(pinned), files, verified: true };
}

if (isMain(import.meta)) {
  try {
    const options = Object.fromEntries(['tag', 'provider', 'directory', 'save-to', 'checksums-sha256', 'commit', 'timeout-seconds']
      .map(name => [name, { type: 'string' }]));
    const { values } = parseArgs({ options: { ...options, segmented: { type: 'boolean' }, help: { type: 'boolean' } } });
    console.log(values.help ? usage : JSON.stringify(await verifyRelease(values), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
