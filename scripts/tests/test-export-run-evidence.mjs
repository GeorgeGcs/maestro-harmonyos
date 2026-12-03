import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildEvidenceReport, exportRunEvidence } from '../export-run-evidence.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t, { foreignTrace = false, traceVersion = 2 } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-evidence-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const runId = randomUUID(), attemptId = randomUUID(), flowExecutionId = randomUUID();
  const attempt = path.join(directory, 'runs', runId, attemptId);
  const ids = [randomUUID(), randomUUID()];
  const identity = { runId, attemptId };
  const json = (kind, data) => JSON.stringify({ protocol: 'maestro.harmonyos.agent', schemaVersion: 1,
    revision: 1, observedAt: '2026-11-21T07:00:00Z', kind, data: { ...identity, ...data } });
  async function write(relative, bytes) {
    const file = path.join(attempt, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
    return { path: relative, sha256: hash(bytes) };
  }
  const yaml = 'appId: demo.test\n---\n- assertVisible: missing\n';
  const source = await write(`sources/${hash(yaml)}.yaml`, yaml);
  const trace = await write('retry-trace.jsonl', [
    { protocol: 'maestro.harmonyos.retry-trace', schemaVersion: traceVersion, event: 'traceStarted', runId,
      attemptId: foreignTrace ? randomUUID() : attemptId, flowExecutionId },
    ...ids.map((stepId, index) => ({ event: 'stepFinished', stepId, flowExecutionId, executionSequence: index + 3,
      retryContext: [{ tryNo: index + 1 }], sourcePath: source.path, sourceSha256: source.sha256,
      sourceOffset: yaml.indexOf('- assertVisible') })),
  ].map(value => JSON.stringify(value)).join('\n') + '\n');
  const entries = [];
  for (const [i, stepId] of ids.entries()) {
    const log = await write(`step-${i + 1}.log`, `log for ${stepId}`);
    entries.push({ stepId, status: 'failed', source: { flow: source.path, commandName: 'AssertConditionCommand' },
      error: { message: '<script>bad()</script>' },
      evidence: [log, trace].map(link => ({ ...link, kind: 'log', state: 'available', phase: 'failure' })) });
  }
  const index = await write('evidence-index.json', json('evidenceIndex', { entries }));
  const result = await write('result.json', json('runResult', { status: 'failed', cleanup: { state: 'unknown', errors: [] },
    failedStepId: ids[1], artifacts: { baseDir: 'unavailable-on-this-host', evidenceIndexPath: index.path } }));
  await write('agent-manifest.json', JSON.stringify({ schemaVersion: 1, ...identity, files: [index, result] }));
  return { attempt, ids };
}

test('renders each retry with its own evidence and keeps unknown cleanup visible', async t => {
  const { attempt, ids } = await fixture(t);
  const report = await buildEvidenceReport(attempt);
  assert.match(report, /设备清理 <strong>unknown<\/strong>/);
  assert.match(report, /YAML 第 3 行/);
  assert.match(report, /尝试 1/);
  assert.match(report, /尝试 2/);
  assert.match(report, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.ok(!report.includes('<script>'));
  const starts = ids.map(id => report.indexOf(`id="${id}"`));
  for (const [i, id] of ids.entries()) {
    assert.ok(starts[i] >= 0);
    const step = report.slice(starts[i], starts[i + 1]);
    assert.ok(step.includes(`log for ${id}`));
    assert.ok(!step.includes(`log for ${ids[1 - i]}`));
  }
});

test('rejects altered attachment and foreign trace even when copied into the attempt', async t => {
  const { attempt } = await fixture(t);
  await fs.writeFile(path.join(attempt, 'step-2.log'), 'foreign log');
  await assert.rejects(buildEvidenceReport(attempt), /Evidence hash differs/);
  const foreign = await fixture(t, { foreignTrace: true });
  await assert.rejects(buildEvidenceReport(foreign.attempt), /trace.*for this attempt/);
});

test('exports retained v1 retry evidence and refuses unknown trace versions', async t => {
  const { attempt, ids } = await fixture(t, { traceVersion: 1 });
  const report = await buildEvidenceReport(attempt);
  assert.match(report, /YAML 第 3 行/);
  assert.match(report, /尝试 2/);
  assert.ok(report.includes(`log for ${ids[1]}`));
  const unsupported = await fixture(t, { traceVersion: 3 });
  await assert.rejects(buildEvidenceReport(unsupported.attempt), /trace.*for this attempt/);
});

test('exporting from the recorder writes a new offline report and preserves an existing destination', async t => {
  const { attempt } = await fixture(t);
  const directory = path.dirname(attempt);
  const output = path.join(directory, 'review.html');
  assert.equal(await exportRunEvidence(attempt, output), output);
  assert.equal(await fs.readFile(output, 'utf8'), await buildEvidenceReport(attempt));
  await fs.writeFile(output, 'existing report');
  await assert.rejects(exportRunEvidence(attempt, output), { code: 'EEXIST' });
  assert.equal(await fs.readFile(output, 'utf8'), 'existing report');
  assert.ok(!(await fs.readdir(directory)).some(name => name.startsWith('.maestro-run-report-')));
});

test('publication failure leaves the final name free and a retry publishes a complete report', async t => {
  const { attempt } = await fixture(t);
  const output = path.join(path.dirname(attempt), 'retry.html');
  const fail = t.mock.method(fs, 'link', async (prepared, destination) => {
    assert.equal(destination, output);
    assert.match(await fs.readFile(prepared, 'utf8'), /<\/html>$/);
    throw Object.assign(new Error('fixture I/O failure'), { code: 'EIO' });
  });
  await assert.rejects(exportRunEvidence(attempt, output), { code: 'EIO' });
  await assert.rejects(fs.stat(output), { code: 'ENOENT' });
  fail.mock.restore();
  await exportRunEvidence(attempt, output);
  assert.equal(await fs.readFile(output, 'utf8'), await buildEvidenceReport(attempt));
});

test('a single step budgets each image before base64 conversion and counts the complete HTML', async t => {
  const { attempt } = await fixture(t);
  const html = await buildEvidenceReport(attempt);
  await assert.rejects(buildEvidenceReport(attempt, {maxOutputBytes: Buffer.byteLength(html)-1}), /size limit/);
  assert.equal(await buildEvidenceReport(attempt, {maxOutputBytes: Buffer.byteLength(html)}), html);
  const idx = path.join(attempt, 'evidence-index.json');
  const index = JSON.parse(await fs.readFile(idx));
  const image = Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), Buffer.alloc(4096)]);
  for (const name of ['one.png','two.png']) {
    await fs.writeFile(path.join(attempt, name), image);
    index.data.entries[0].evidence.push({path:name,kind:'screenshot',state:'available',sha256:hash(image)});
  }
  const raw = JSON.stringify(index); await fs.writeFile(idx, raw);
  const manifestFile = path.join(attempt, 'agent-manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestFile));
  manifest.files.find(file => file.path === 'evidence-index.json').sha256 = hash(raw);
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  let encodings = 0;
  const toString = Buffer.prototype.toString;
  t.mock.method(Buffer.prototype,'toString',function (...args) {
    if (args[0] === 'base64') encodings++;
    return toString.apply(this,args);
  });
  await assert.rejects(buildEvidenceReport(attempt, {maxOutputBytes: 11000}), /limit/);
  assert.equal(encodings, 1);
});
