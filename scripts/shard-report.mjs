import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from './is-main.mjs';
import { noLinks, requireValue } from './validation/io.mjs';
import { compareBatch, loadBatch } from './shards/results.mjs';
import { renderReview } from './shards/report-view.mjs';

const usage = 'node scripts/shard-report.mjs --input summary.json [--baseline previous/summary.json] ' +
  '--output <new.html|new.json> [--verify-evidence] [--require-success]';

export async function writeReview({ input, baseline, output, verifyEvidence = false }) {
  const extension = typeof output === 'string' ? path.extname(output).toLowerCase() : '';
  requireValue(input && ['.html', '.json'].includes(extension), usage);
  await noLinks(output);
  const receipts = [], previous = [];
  const current = await loadBatch(input, verifyEvidence, row => receipts.push(row));
  const before = baseline ? await loadBatch(baseline, verifyEvidence, row => previous.push(row)) : undefined;
  const review = compareBatch(current, before, receipts, previous);
  const result = extension === '.json' ? JSON.stringify(review, null, 2) + '\n' : renderReview(review);
  requireValue(Buffer.byteLength(result) <= 48 * 1024 * 1024, 'Report exceeds the output limit.');
  await fs.writeFile(output, result, { flag: 'wx', mode: 0o600 });
  return review;
}

export async function run(args) {
  const { values } = parseArgs({ args, options: {
    input: { type: 'string' }, baseline: { type: 'string' }, output: { type: 'string' },
    'verify-evidence': { type: 'boolean' }, 'require-success': { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return 0; }
  if (values.baseline === '') throw new Error(usage);
  const { current: report } = await writeReview({ ...values, verifyEvidence: values['verify-evidence'] });
  console.log(`${report.status} · ${report.totals.passed}/${report.executions} passed · ${report.elapsedMs} ms · ${report.shards.length} device(s)`);
  if (!values['require-success'] || report.status === 'passed') return 0;
  return report.status === 'failed' ? 1 : 2;
}

if (isMain(import.meta)) {
  try { process.exitCode = await run(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
