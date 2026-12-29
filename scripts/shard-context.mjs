import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { isMain } from './is-main.mjs';
import { validateBatch } from './shards/results.mjs';
import { normalizeEnvironment } from './shards/context.mjs';
import { hash, noLinks, readBytes, requireValue, uniqueJson } from './validation/io.mjs';

const usage = 'node scripts/shard-context.mjs --profile profile.json --input summary.json [--input ...] ' +
  '[--profile another.json --input ...] --output <new.json>';

// Bind operator-provided settings to exact summary bytes, without storing machine paths.
// The series reader still checks each original archive, JUnit and release receipt.
export async function bind(args) {
  const repeat = { type: 'string', multiple: true };
  const { values, tokens } = parseArgs({ args, tokens: true, options: {
    profile: repeat, input: repeat, output: repeat, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return; }
  const [file] = values.output ?? [];
  requireValue(values.output?.length === 1 && file?.toLowerCase().endsWith('.json') &&
    values.profile?.length && values.profile.length <= 200 && values.input?.length && values.input.length <= 200, usage);
  await noLinks(file);
  const groups = [], seen = new Set();
  for (const { name, value } of tokens) {
    if (name === 'profile') {
      const environment = normalizeEnvironment(uniqueJson(await readBytes(value, 64 * 1024)));
      groups.push({ environment, summaries: [] });
    } else if (name === 'input') {
      const group = groups.at(-1);
      requireValue(group, 'An --input needs a preceding --profile.');
      const bytes = await readBytes(value, 8 * 1024 * 1024);
      const batch = validateBatch(uniqueJson(bytes));
      const digest = hash(bytes);
      requireValue(batch.shards.length === group.environment.devices.length, 'Device count differs from profile.');
      requireValue(!seen.has(digest), 'Duplicate batch summary.');
      seen.add(digest);
      group.summaries.push(digest);
    }
  }
  requireValue(groups.every(group => group.summaries.length), 'Each profile needs at least one batch.');
  const content = JSON.stringify({ schemaVersion: 1, groups }, null, 2) + '\n';
  requireValue(Buffer.byteLength(content) <= 1024 * 1024, 'Environment manifest is too large.');
  await writeFile(file, content, { flag: 'wx', mode: 0o600 });
  console.log('Bound ' + seen.size + ' batch summaries to ' + groups.length + ' environment declarations.');
}

if (isMain(import.meta)) {
  try { await bind(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
