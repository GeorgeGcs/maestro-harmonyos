import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyRelease } from '../verify-release.mjs';

const tag = 'v0.2.4', commit = 'c'.repeat(40);
const hash = value => createHash('sha256').update(value).digest('hex');
function contents() {
  const payloads = ['recorder-0.2.4.vsix', 'cli-v0.2.4-windows.zip', 'portable-v0.2.4-windows.zip']
    .map(name => ({ name: 'maestro-harmonyos-' + name, bytes: 3, sha256: hash('abc') }));
  const files = { 'release-manifest.json': JSON.stringify({ schemaVersion: 1, version: tag, sourceCommit: commit, payloads }),
    'RELEASE-NOTES.md': '安装说明', ...Object.fromEntries(payloads.map(p => [p.name, 'abc'])) };
  files.SHA256SUMS = Object.entries(files).map(([k,v]) => hash(v) + '  ' + k + '\n').join('');
  return files;
}
const response = files => async (url, options) => {
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'manual');
  assert.equal(url.protocol, 'https:');
  const name = url.pathname.split('/').at(-1);
  if (url.hostname === 'github.com') return Response.redirect('https://release-assets.githubusercontent.com/' + name + '?signature=private');
  return Object.hasOwn(files, name) ? new Response(files[name]) : new Response('', { status: 404 });
};

test('verify the full body, pin the checksum list and refuse to overwrite an old release', async t => {
  const base = await mkdtemp(path.join(tmpdir(), 'release-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const save = path.join(base, 'v0.2.4');
  const files = contents();
  const options = { tag, commit, provider: 'github', 'save-to': save, 'checksums-sha256': hash(files.SHA256SUMS) };
  const result = await verifyRelease(options, response(files));
  assert.equal(result.checksumsPinned, true);
  assert.equal(result.files.length, 6);
  assert.equal((await readdir(save)).length, 6);
  assert.doesNotMatch(JSON.stringify(result), /signature/);
  assert.deepEqual((await verifyRelease({ tag, directory: save })).files, result.files);
  await assert.rejects(verifyRelease(options, response(files)), /EEXIST/);
  await writeFile(path.join(save, result.files.at(-1).name), 'aZc');
  await assert.rejects(verifyRelease({ tag, directory: save }), /SHA-256/);
});

test('download timeout applies to the whole file and never changes offline reads', async t => {
  const base = await mkdtemp(path.join(tmpdir(), 'release-timeout-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const files = contents();
  const opts = { tag, provider: 'github', segmented: true };
  for (const value of ['0', '-1', '2.5', '1e3', '080', '7201', '30000', '']) {
    await assert.rejects(verifyRelease({ ...opts, 'timeout-seconds': value }, response(files)), /--timeout-seconds/);
  }
  await assert.rejects(verifyRelease({ tag, directory: base, 'timeout-seconds': '60' }), /--timeout-seconds/);
  const result = await verifyRelease({ ...opts, 'timeout-seconds': '7200' }, response(files));
  assert.equal(result.verified, true);
  const save = path.join(base, 'interrupted');
  let requests = 0;
  const timeout = (_, { signal }) => new Promise((resolve, reject) => {
    requests++;
    const timer = setTimeout(() => reject(new Error('Missing deadline')), 5000);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
  await assert.rejects(verifyRelease({ ...opts, 'save-to': save, 'timeout-seconds': '1' }, timeout),
    /SHA256SUMS.*timed out.*--timeout-seconds/);
  assert.equal(requests, 1);
  assert.deepEqual(await readdir(save), []);
});

test('segmented verification starts over on a transient metadata failure, never on HTTP errors', async () => {
  const files = contents();
  const options = { tag, provider: 'github', segmented: true, 'checksums-sha256': hash(files.SHA256SUMS) };
  let reads = 0;
  const result = await verifyRelease(options, async (url, opts) => {
    if (url.pathname.endsWith('/SHA256SUMS')) {
      assert.equal(opts.headers.Range, undefined);
      if (++reads === 1) throw new TypeError('fetch failed', { cause: { code: 'EAI_AGAIN' } });
    }
    return response(files)(url, opts);
  });
  assert.equal(reads, 3); // failed request, original URL, redirect
  assert.equal(result.files[0].sha256, hash(files.SHA256SUMS));
  let attempts = 0;
  await assert.rejects(verifyRelease(options, async () => {
    attempts++;
    return new Response(null, { status: 429 });
  }), /HTTP 429/);
  assert.equal(attempts, 1);
});

test('range download keeps byte order after an interrupted block and rejects ambiguous slices', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'release-ranges-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = contents(), part = 4 * 1024 * 1024;
  const manifest = JSON.parse(files['release-manifest.json']);
  const zip = manifest.payloads[1];
  files[zip.name] = Buffer.concat([Buffer.alloc(part, 77), Buffer.from('last')]);
  Object.assign(zip, { bytes: files[zip.name].length, sha256: hash(files[zip.name]) });
  files['release-manifest.json'] = JSON.stringify(manifest);
  files.SHA256SUMS = Object.entries(files).filter(([name]) => name !== 'SHA256SUMS')
    .map(([name, bytes]) => hash(bytes) + '  ' + name + '\n').join('');
  const options = { tag, provider: 'github', segmented: true, 'checksums-sha256': hash(files.SHA256SUMS) };
  const normal = response(files), ranges = [];
  const transport = mode => async (url, init) => {
    if (!init.headers.Range || url.hostname === 'github.com') return normal(url, init);
    assert.equal(url.pathname, '/' + zip.name);
    const offset = init.headers.Range;
    ranges.push(offset);
    const [a, b] = offset.slice(6).split('-').map(Number);
    if (mode === 'busy') return new Response(null, { status: 429 });
    if (mode === 'ignored') return new Response('a');
    const bytes = files[zip.name].subarray(a, b + 1);
    const body = mode === 'retry' && ranges.length === 1 ? bytes.subarray(0, 3) : bytes;
    return new Response(body, { status: 206, headers: {
      'Content-Range': 'bytes ' + (mode === 'wrong' ? 1 : a) + '-' + b + '/' + zip.bytes,
    } });
  };
  const report = await verifyRelease({ ...options, 'save-to': path.join(root, 'valid') }, transport('retry'));
  assert.equal(report.files.find(f => f.name === zip.name).sha256, zip.sha256);
  assert.deepEqual(ranges, ['bytes=0-4194303', 'bytes=0-4194303', 'bytes=4194304-4194307']);
  for (const [mode, pattern] of [['busy', /HTTP 429/], ['wrong', /Unexpected Content-Range/], ['ignored', /ignored Range/]]) {
    const save = path.join(root, mode), before = ranges.length;
    await assert.rejects(verifyRelease({ ...options, 'save-to': save }, transport(mode)), pattern);
    assert.equal(ranges.length, before + 1);
    assert.ok(!(await readdir(save)).some(name => name === zip.name || name.endsWith('.part')));
  }
  await assert.rejects(verifyRelease({ tag, directory: root, segmented: true }), /--tag/);
});

test('reject inconsistent manifests, malformed lists, missing downloads and insecure redirects', async () => {
  const options = { tag, provider: 'atomgit' };
  const files = contents();
  await assert.rejects(verifyRelease({ ...options, tag: '../main' }), /--tag/);
  await assert.rejects(verifyRelease({ ...options, provider: 'unknown' }), /--tag/);
  await assert.rejects(verifyRelease({ ...options, commit: 'e'.repeat(40) }, response(files)), /identity/);
  await assert.rejects(verifyRelease({ ...options, 'checksums-sha256': '0'.repeat(64) }, response(files)), /SHA-256/);
  await assert.rejects(verifyRelease(options, response({})), /SHA256SUMS: HTTP 404/);
  await assert.rejects(verifyRelease(options, response({ ...files, SHA256SUMS: files.SHA256SUMS.repeat(2) })), /duplicate/);
  await assert.rejects(verifyRelease(options, response({ ...files, 'RELEASE-NOTES.md': '<html>not a release</html>' })), /SHA-256/);
  const ambiguous = contents();
  const original = ambiguous['release-manifest.json'];
  ambiguous['release-manifest.json'] = '{"version":"v0.0.1",' + original.slice(1);
  ambiguous.SHA256SUMS = ambiguous.SHA256SUMS.replace(hash(original), hash(ambiguous['release-manifest.json']));
  await assert.rejects(verifyRelease(options, response(ambiguous)), /ambiguous release-manifest/);
  await assert.rejects(verifyRelease(options, async () => Response.redirect('http://invalid.example/a')), /redirect/);
  await assert.rejects(verifyRelease(options, async () => Response.redirect('https://invalid.example/a')), /Too many/);
  await assert.rejects(verifyRelease(options, response({ ...files, 'maestro-harmonyos-cli-v0.2.4-windows.zip': 'abcd' })), /too large/);
});
