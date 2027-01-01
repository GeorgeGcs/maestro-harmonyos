import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildEvidenceReport, buildEvidenceSummary, exportRunEvidence, verifyZipTooling } from '../export-run-evidence.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t, { foreignTrace = false, traceVersion = 2, recorder = false, screenshots = [],
  timed = false, reversed = false, recovered = false, firstSequence = 3, channel = 'step=4 input=1 kind=INPUT_TAP receipt=unknown',
  resultFlowHash, manifestFlow = true, cleanupErrors = [], layout = false, syntheticFirstStep = false, temp = os.tmpdir() } = {}) {
  const directory = await fs.mkdtemp(path.join(temp, 'maestro-evidence-test-'));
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
  const source = await write(recorder ? 'flow.yaml' : `sources/${hash(yaml)}.yaml`, yaml);
  const trace = await write('retry-trace.jsonl', [
    { protocol: 'maestro.harmonyos.retry-trace', schemaVersion: traceVersion, event: 'traceStarted', runId,
      attemptId: foreignTrace ? randomUUID() : attemptId, flowExecutionId },
    ...ids.flatMap((stepId, index) => [
      ...(timed ? [{ event: 'stepStarted', stepId, flowExecutionId, executionSequence: index + firstSequence, elapsedNanos: index * 1e9 }] : []),
      { event: 'stepFinished', stepId, flowExecutionId, executionSequence: index + firstSequence,
      elapsedNanos: index * 1e9 + (index ? 160 : 420) * 1e6,
      ...(layout && {commandIndex: 0, outcome:'Failed'}),
      commandName: syntheticFirstStep && index === 0 ? 'DefineVariablesCommand' : 'AssertConditionCommand',
      retryContext: [{ tryNo: index + 1 }], sourcePath: source.path, sourceSha256: source.sha256,
      sourceOffset: yaml.indexOf('- assertVisible') }]),
  ].map(value => JSON.stringify(value)).join('\n') + '\n');
  const entries = [];
  for (const [i, stepId] of ids.entries()) {
    const log = await write(`step-${i + 1}.log`, `log for ${stepId}`);
    entries.push({ stepId, status: cleanupErrors.length || (recovered && i) ? 'passed' : 'failed',
      source: syntheticFirstStep && i === 0 ? null : { flow: source.path, commandName: 'AssertConditionCommand', ...(layout && {commandIndex: 0}) },
      error: cleanupErrors.length ? null : { message: '<script>bad()</script>' },
      evidence: (recorder ? [log] : [log, trace]).map(link => ({ ...link, kind: 'log', state: 'available', phase: 'failure' })) });
    if (i && !recorder && channel) entries[i].evidence.push({
      ...await write(`transport-${stepId}.log`, channel),
      kind: 'log', state: 'available', phase: 'after',
    });
    if (!i && layout) {
      for (const [side, phase] of ['before','failure'].entries()) {
        const stem = 'step-004-assertVisible' + (side ? '' : '-before');
        const image = Buffer.alloc(layout === 'large' && !side ? 4194305 : 24);
        Buffer.from('89504e470d0a1a0a0000000d49484452','hex').copy(image);
        image.writeUInt32BE(200, 16); image.writeUInt32BE(200, 20);
        const tree = { attributes: { bounds: '[0,0][200,200]' }, children: [
          { attributes: { id: 'submitOrder', bounds: '[20,0][90,90]', text: 'private-label-' + side } },
        ] };
        const item = { phase, state: 'available', capturedAt: side ? '2026-11-21T07:00:03Z' : '2026-11-21T07:00:01Z' };
        entries[i].evidence.push({ ...item, kind:'hierarchy', ...await write('flows/a/screen-hierarchy/'+stem+'.json',JSON.stringify(tree)) },
          { ...item, kind:'screenshot', ...await write('flows/a/screenshots/'+stem+'.png',image) });
      }
    }
    for (const { name, ...overrides } of screenshots[i] ?? []) {
      const link = await write(name, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(name)]));
      entries[i].evidence.push({ ...link, kind: 'screenshot', state: 'available', phase: 'failure', ...overrides });
    }
  }
  if (reversed) entries.reverse();
  const index = await write('evidence-index.json', json('evidenceIndex', { entries }));
  const result = await write('result.json', json('runResult', { status: cleanupErrors.length || recovered ? 'passed' : 'failed',
    ...(layout && { startedAt: '2026-11-21T07:00:00Z', endedAt: '2026-11-21T07:00:05Z' }),
    cleanup: { state: 'unknown', errors: cleanupErrors }, flow: recorder ? { path: source.path, sha256: resultFlowHash ?? source.sha256 } : null,
    failedStepId: cleanupErrors.length || recovered ? null : ids[1], artifacts: { baseDir: 'unavailable-on-this-host', evidenceIndexPath: index.path } }));
  const files = recorder && manifestFlow ? [index, result, source] : [index, result];
  await write('agent-manifest.json', JSON.stringify({ schemaVersion: 1, ...identity, files }));
  return { attempt, ids };
}

test('offline report pairs frames in one execution only, excludes labels, rejects changed layouts', async t => {
  const { attempt } = await fixture(t, { timed:true, reversed:true, layout:true });
  const html = await buildEvidenceReport(attempt);
  assert.equal(html.match(/<figure class="pair">/g)?.length, 2);
  assert.equal(html.match(/data:image\/png;base64,/g)?.length, 2);
  assert.match(html, /操作前截图/);
  assert.match(html, /失败时截图/);
  assert.match(html, /submitOrder <small>文字<\/small>/);
  assert.doesNotMatch(html, /private-label|<script/);
  assert.doesNotMatch(JSON.stringify(await buildEvidenceSummary(attempt)), /private-label|submitOrder/);
  await fs.writeFile(path.join(attempt, 'flows/a/screen-hierarchy/step-004-assertVisible-before.json'), '{}');
  await assert.rejects(buildEvidenceReport(attempt), /hash differs/);
});

test('a large authenticated image is available without forcing a layout overlay', async t => {
  const { attempt } = await fixture(t, { timed:true, layout:'large' });
  const html = await buildEvidenceReport(attempt);
  assert.equal(html.match(/data:image\/png;base64,/g)?.length, 2);
  assert.match(html, /部分画面或控件树缺失/);
});

test('summary distinguishes the first failed try, the final outcome and cleanup', async t => {
  const { attempt, ids } = await fixture(t, { timed: true, reversed: true, recovered: true,
    channel: 'step=4 layout=1 rpc=failed reason=rpc_timeout policy=fallback\nstep=4 layout=1 hdc=ok route=fallback' });
  const summary = await buildEvidenceSummary(attempt);
  assert.equal(summary.status, 'passed');
  assert.equal(summary.cleanup.state, 'unknown');
  assert.equal(summary.firstFailedStepId, ids[0]);
  assert.equal(summary.failedStepId, null);
  assert.equal(summary.slowestStepId, ids[0]);
  assert.equal(summary.firstUnconfirmedStepId, null);
  assert.equal(summary.totals.fallbackOk, 1);
  assert.equal(summary.totals.requested, 0);
  assert.equal(summary.steps[0].command, 'assertVisible');
  assert.equal(summary.steps[0].line, 3);
  assert.deepEqual(summary.steps.map(step => [step.stepId, step.elapsedMs, step.retry]), [[ids[0], 420, [1]], [ids[1], 160, [2]]]);
  const html = await buildEvidenceReport(attempt);
  assert.ok(html.includes(`href="#${ids[0]}">首次失败`));
  assert.ok(html.includes(`href="#${ids[0]}">最慢步骤 · 420 ms`));
  assert.ok(html.includes(`href="#${ids[1]}">取树回退`));
  assert.deepEqual(summary.steps.map(step => step.sequence), [3, 4]);
  assert.match(html, /<span>#4 · assertVisible · 第 3 行/);
  assert.match(html, /<span>#5 · assertVisible · 第 3 行/);
});

test('the CI file contains counts and step IDs without log, source or device content', async t => {
  const { attempt, ids } = await fixture(t, { cleanupErrors: [{ code: 'CLOSE', message: 'private-serial' }] });
  const output = path.join(attempt, 'summary.json');
  await exportRunEvidence(attempt, output, () => assert.fail('JSON must work without zip tooling'));
  const text = await fs.readFile(output, 'utf8');
  assert.doesNotMatch(text, /unavailable-on-this-host|private-serial|console|script|INPUT_TAP|\.yaml|demo\.test|log for/);
  const summary = JSON.parse(text);
  assert.equal(summary.cleanup.errorCount, 1);
  assert.equal(summary.firstUnconfirmedStepId, ids[1]);
  assert.equal(summary.totals.unknown, 1);
  assert.equal(summary.slowestStepId, null);
  assert.deepEqual(summary.steps.map(step => step.elapsedMs), [null, null]);
  await assert.rejects(exportRunEvidence(attempt, output), { code: 'EEXIST' });
  assert.equal(await fs.readFile(output, 'utf8'), text);
});

test('a stale channel or missing transport data is not counted as zero successful commands', async t => {
  for (const channel of [null, 'step=5 input=1 kind=INPUT_TAP receipt=confirmed']) {
    const { attempt, ids } = await fixture(t, { channel, traceVersion: 1 });
    const summary = await buildEvidenceSummary(attempt);
    assert.equal(summary.totals.confirmed, null);
    assert.equal(summary.firstUnconfirmedStepId, channel ? ids[1] : null);
    assert.equal(summary.totals.incomplete, channel ? 1 : 0);
  }
});

test('the compact format verifies its attachments before publishing any output', async t => {
  const name = 'assert-screenshot/step-005-assertScreenshot-diff.png';
  const { attempt, ids } = await fixture(t, { screenshots: [[{ name }]] });
  const output = path.join(attempt, 'report.json');
  const summary = await buildEvidenceSummary(attempt);
  assert.equal(summary.totals.visual, 1);
  assert.ok((await buildEvidenceReport(attempt)).includes(`href="#${ids[0]}">查看截图比对`));
  await fs.appendFile(path.join(attempt, name), 'tamper');
  await assert.rejects(exportRunEvidence(attempt, output), /Evidence hash differs/);
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
});

test('the summary schema accepts complete, absent and unusable logs and rejects added free text', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-summary-schema-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const [i, channel] of [null, 'step=4 layout=1 rpc=ok', 'step=5 layout=2 rpc=ok'].entries()) {
    const { attempt } = await fixture(t, { channel, timed: true });
    await exportRunEvidence(attempt, path.join(directory, i + '.json'));
  }
  const schema = fileURLToPath(new URL('../../docs/protocol/run-summary-v1.schema.json', import.meta.url));
  const command = [
    "$ErrorActionPreference = 'Stop'",
    'foreach ($file in Get-ChildItem -LiteralPath $env:SUMMARY_FIXTURES -Filter *.json) {',
    '$text = Get-Content -Raw -LiteralPath $file.FullName',
    'if (!(Test-Json -Json $text -SchemaFile $env:SUMMARY_SCHEMA)) { exit 1 }',
    '$record = $text | ConvertFrom-Json -AsHashtable',
    '$record.steps[0].deviceId = "private"',
    'if (Test-Json -Json ($record | ConvertTo-Json -Depth 12) -SchemaFile $env:SUMMARY_SCHEMA -ErrorAction SilentlyContinue) { exit 2 }',
    '}',
  ].join('\n');
  const shell = process.env.TEST_POWERSHELL_PATH || 'pwsh';
  try {
    await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, env: { ...process.env, SUMMARY_SCHEMA: schema, SUMMARY_FIXTURES: directory },
    });
  } catch (error) {
    if (error.code === 'ENOENT' && !process.env.TEST_POWERSHELL_PATH) return t.skip('Schema tests require PowerShell 7');
    throw error;
  }
});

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
    assert.equal(step.includes('设备执行结果未知'), i === 1);
    assert.ok(!step.includes(`log for ${ids[1 - i]}`));
  }
});

test('visual evidence stays with its retry and stem, with ordinary failure screenshots separate', async t => {
  const stem = 'flows/a/assert-screenshot/step-003-assertScreenshot-结果页';
  const next = 'flows/b/assert-screenshot/step-003-assertScreenshot-结果页';
  const other = 'flows/a/assert-screenshot/step-1002-assertScreenshot';
  const screenshots = [
    [{ name: stem + '-diff.png' }, { name: 'flows/a/screenshots/step-003-assertScreenshot-actual.png' },
      { name: stem + '-actual.png' }, { name: stem + '-expected.png' },
      { name: 'flows/a/assert-screenshot/step-008-assertScreenshot-diff.png', phase: 'before' }],
    [{ name: next + '-actual.png' }, { name: other + '-diff.png' }, { name: next + '-expected.png' }],
  ];
  const { attempt, ids } = await fixture(t, { screenshots });
  const report = await buildEvidenceReport(attempt);
  const split = report.indexOf(`id="${ids[1]}"`);
  const first = report.slice(report.indexOf(`id="${ids[0]}"`), split), second = report.slice(split);
  const groups = step => [...step.matchAll(/<section class="comparison">([\s\S]*?)<\/section>/g)].map(match => match[1]);
  const labels = group => [...group.matchAll(/<figcaption>([^<]+)<\/figcaption>/g)].map(match => match[1]);
  assert.deepEqual(groups(first).map(labels), [['基准图', '实际图', '差异图']]);
  assert.deepEqual(groups(second).map(labels), [['基准图', '实际图'], ['差异图']]);
  assert.match(first, /<figcaption>步骤截图（失败时）<\/figcaption>/);
  assert.equal((first.match(/<img /g) ?? []).length, 5);
  for (const [i, step] of [first, second].entries()) {
    for (const { name } of screenshots[i]) {
      const encoded = (await fs.readFile(path.join(attempt, name))).toString('base64');
      assert.ok(step.includes(encoded));
      assert.ok(!(i === 0 ? second : first).includes(encoded));
    }
  }
  const limit = Buffer.byteLength(report);
  assert.equal(await buildEvidenceReport(attempt, { maxOutputBytes: limit }), report);
  await assert.rejects(buildEvidenceReport(attempt, { maxOutputBytes: limit - 1 }), /size limit/);
});

test('a size mismatch shows the two available images and never invents a difference image', async t => {
  const stem = 'assert-screenshot/step-005-assertScreenshot';
  const { attempt } = await fixture(t, { screenshots: [[{ name: stem + '-actual.png' }, { name: stem + '-expected.png' }]] });
  const html = await buildEvidenceReport(attempt);
  assert.match(html, /alt="基准图"[\s\S]*alt="实际图"/);
  assert.doesNotMatch(html, /差异图/);
});

test('visual attachments still require a confined path, matching hash and bounded file size', async t => {
  const name = 'assert-screenshot/step-005-assertScreenshot-diff.png';
  const { attempt } = await fixture(t, { screenshots: [[{ name }]] });
  await fs.appendFile(path.join(attempt, name), 'modified');
  await assert.rejects(buildEvidenceReport(attempt), /Evidence hash differs/);
  await fs.truncate(path.join(attempt, name), 16 * 1024 * 1024 + 1);
  await assert.rejects(buildEvidenceReport(attempt), /read limit/);
  const escape = await fixture(t, { screenshots: [[{ name, path: '../' + name }]] });
  await assert.rejects(buildEvidenceReport(escape.attempt), /Invalid relative artifact path/);
  const conflict = await fixture(t, { screenshots: [[{ name }, { name, sha256: 'f'.repeat(64) }]] });
  await assert.rejects(buildEvidenceReport(conflict.attempt), /Conflicting step attachment references/);
});

test('rejects altered attachment and foreign trace even when copied into the attempt', async t => {
  const { attempt } = await fixture(t);
  await fs.writeFile(path.join(attempt, 'step-2.log'), 'foreign log');
  await assert.rejects(buildEvidenceReport(attempt), /Evidence hash differs/);
  const foreign = await fixture(t, { foreignTrace: true });
  await assert.rejects(buildEvidenceReport(foreign.attempt), /trace.*for this attempt/);
});

test('failure link targets content inside the step so fragment navigation reopens it', async t => {
  const { attempt, ids } = await fixture(t);
  const html = await buildEvidenceReport(attempt);
  const target = /href="#([^"]+)">跳到报告的失败步骤/.exec(html)?.[1];
  assert.equal(target, ids[1]);
  const detail = [...html.matchAll(/<details class="step"[^>]*><summary>[^<]*<\/summary>\s*<p id="([^"]+)"/g)]
    .filter(match => match[1] === target);
  assert.equal(detail.length, 1);
});

test('the first trace event is step one in both the timeline and the details, including generated steps', async t => {
  const { attempt } = await fixture(t, { syntheticFirstStep: true, firstSequence: 0, channel: null });
  const html = await buildEvidenceReport(attempt);
  assert.match(html, /<span>#1 · DefineVariablesCommand/);
  assert.match(html, /<summary>#1 · DefineVariablesCommand/);
  assert.match(html, /<summary>#2 · AssertConditionCommand/);
  assert.deepEqual((await buildEvidenceSummary(attempt)).steps.map(step => step.sequence), [0, 1]);
});

test('recorder replay exports its registered flow.yaml without inventing a line number', async t => {
  const { attempt, ids } = await fixture(t, { recorder: true });
  const report = await buildEvidenceReport(attempt);
  assert.match(report, /已核对源码快照，未取得可定位的行号/);
  assert.doesNotMatch(report, /YAML 第/);
  assert.ok(report.includes(`href="#${ids[1]}"`));
  assert.ok(report.includes(`log for ${ids[1]}`));
  const mismatch = await fixture(t, { recorder: true, resultFlowHash: '0'.repeat(64) });
  await assert.rejects(buildEvidenceReport(mismatch.attempt), /flow.yaml/);
  const missing = await fixture(t, { recorder: true, manifestFlow: false });
  await assert.rejects(buildEvidenceReport(missing.attempt), /flow.yaml/);
  await fs.appendFile(path.join(attempt, 'flow.yaml'), '\n# changed after capture');
  await assert.rejects(buildEvidenceReport(attempt), /Evidence hash differs/);
});

test('a passed Flow with unconfirmed cleanup shows each recorded cause separately', async t => {
  const { attempt } = await fixture(t, { cleanupErrors: [
    { kind: 'environment', code: 'DEVICE_RECOVERY_REQUIRED', message: 'Session ended before cleanup.',
      details: { deviceId: 'private-serial' } },
    { kind: 'transport', code: 'DRIVER_CLOSE_FAILED', message: 'Close failed: <Timeout>' },
  ] });
  const report = await buildEvidenceReport(attempt);
  assert.match(report, /执行结果 <strong>passed<\/strong>/);
  assert.match(report, /设备清理 <strong>unknown<\/strong>/);
  assert.match(report, /DEVICE_RECOVERY_REQUIRED.*Session ended before cleanup\./);
  assert.match(report, /DRIVER_CLOSE_FAILED.*Close failed: &lt;Timeout&gt;/);
  assert.doesNotMatch(report, /private-serial|跳到报告的失败步骤/);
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

test('Windows publishes a complete report without hard links and still refuses to replace a file', { skip: process.platform !== 'win32' }, async t => {
  const { attempt } = await fixture(t);
  const output = path.join(path.dirname(attempt), 'report [fallback].html');
  t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('Hard links unsupported'), { code: 'EPERM' }); });
  const twoExports = await Promise.allSettled([exportRunEvidence(attempt, output), exportRunEvidence(attempt, output)]);
  assert.equal(twoExports.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = twoExports.find(result => result.status === 'rejected');
  assert.equal(rejected.reason.code, 'EEXIST');
  assert.equal(await fs.readFile(output, 'utf8'), await buildEvidenceReport(attempt));
});

test('an exported ZIP in the system temp directory unpacks to the same offline page', async t => {
  const exec = promisify(execFile);
  try { await exec('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major']); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return t.skip('ZIP export requires PowerShell 7');
  }
  const { attempt } = await fixture(t, { temp: process.platform === 'darwin' ? '/tmp' : os.tmpdir() });
  const output = path.join(path.dirname(attempt), '测试 report.zip');
  const extracted = path.join(path.dirname(attempt), 'review');
  await exportRunEvidence(attempt, output);
  const unpacker = fileURLToPath(new URL('../agent-bundle-zip.ps1', import.meta.url));
  await exec('pwsh', ['-NoProfile', '-File', unpacker, '-Mode', 'Extract', '-Archive', output, '-Directory', extracted]);
  assert.deepEqual(await fs.readdir(extracted), ['index.html']);
  assert.equal(await fs.readFile(path.join(extracted, 'index.html'), 'utf8'), await buildEvidenceReport(attempt));
});

test('a ZIP export fails fast with an actionable message when pwsh is missing', async t => {
  const { attempt } = await fixture(t);
  const output = path.join(path.dirname(attempt), 'report.zip');
  const missingPwsh = async () => { throw Object.assign(new Error('spawn pwsh ENOENT'), { code: 'ENOENT' }); };
  await assert.rejects(exportRunEvidence(attempt, output, () => verifyZipTooling(missingPwsh)), error => {
    assert.equal(error.code, 'ZIP_TOOLING_UNAVAILABLE');
    assert.match(error.message, /PowerShell 7\+ \(pwsh\) is not installed/);
    assert.match(error.message, /export the report as \.html instead/);
    return true;
  });
  assert.ok(!(await fs.readdir(path.dirname(attempt))).some(name => name.startsWith('.maestro-run-report-')));
});

test('verifyZipTooling accepts PowerShell 7 and maps a broken pwsh to a clear error', async t => {
  const execTool = async (tool, args) => {
    assert.equal(tool, 'pwsh');
    assert.equal(args[3], '$PSVersionTable.PSVersion.Major');
    return { stdout: '7\n' };
  };
  await verifyZipTooling(execTool);
  const broken = async () => { throw Object.assign(new Error('spawn pwsh ENOTDIR'), { code: 'ENOTDIR' }); };
  await assert.rejects(verifyZipTooling(broken), error => {
    assert.equal(error.code, 'ZIP_TOOLING_UNAVAILABLE');
    assert.match(error.message, /not runnable from this shell/);
    return true;
  });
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
  // Leave exactly one byte too little for the second image. Changes to the
  // navigation or the size of UTF-8 labels must not move the test boundary.
  const complete = await buildEvidenceReport(attempt);
  const encoded = image.toString('base64');
  const second = complete.lastIndexOf(encoded);
  assert.ok(complete.indexOf(encoded) >= 0 && second > complete.indexOf(encoded));
  const maxOutputBytes = Buffer.byteLength(complete.slice(0, second)) + encoded.length - 1;
  let encodings = 0;
  const toString = Buffer.prototype.toString;
  t.mock.method(Buffer.prototype,'toString',function (...args) {
    if (args[0] === 'base64') encodings++;
    return toString.apply(this,args);
  });
  await assert.rejects(buildEvidenceReport(attempt, { maxOutputBytes }), /limit/);
  assert.equal(encodings, 1);
});
