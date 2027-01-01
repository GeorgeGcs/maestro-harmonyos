import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from './is-main.mjs';
import { hash, noLinks, readBytes, requireValue } from './validation/io.mjs';

const usage = 'node scripts/visual-regions.mjs --image approved.png [--include x,y,w,h] [--ignore x,y,w,h ...]';

function rectangle(value, [left, top, width, height]) {
  requireValue(typeof value === 'string' && /^(?:\d{1,5},){3}\d{1,5}$/.test(value), usage);
  const [x, y, w, h] = value.split(',').map(Number);
  requireValue(w > 0 && h > 0 && x >= left && y >= top && x + w <= left + width && y + h <= top + height,
    'Rectangle must have positive area and fit inside the selected bounds.');
  return [x, y, w, h];
}

export async function createRegions(args) {
  const { values } = parseArgs({ args, options: {
    image: { type: 'string' }, include: { type: 'string' }, ignore: { type: 'string', multiple: true },
    help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return; }
  requireValue(values.image?.trim() && (values.include || values.ignore?.length) && (values.ignore?.length ?? 0) <= 32, usage);
  const image = path.resolve(values.image);
  const bytes = await readBytes(image);
  // The CLI decodes the actual image. These fields only bind coordinates to one reference.
  requireValue(bytes.length >= 33 && bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452',
    'Choose a reference PNG.');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  requireValue(width > 0 && height > 0 && width <= 16384 && height <= 16384 &&
    width * height <= (bytes[24] === 16 ? 8388608 : 16777216), 'Reference outside supported dimensions.');
  const frame = [0, 0, width, height];
  const include = values.include === undefined ? frame : rectangle(values.include, frame);
  const ignore = (values.ignore ?? []).map(s => rectangle(s, include));
  const [x, y, w, h] = include;
  const pixels = Buffer.alloc(w * h, 1);
  for (const [l, t, iw, ih] of ignore) {
    for (let row = t; row < t + ih; row++) {
      const from = (row - y) * w + l - x;
      pixels.fill(0, from, from + iw);
    }
  }
  const compared = pixels.reduce((sum, p) => sum + p, 0);
  requireValue(compared > 0, 'No pixels left to compare.');
  const output = image + '.regions.json';
  await noLinks(output);
  const metadata = { version: 1, imageSha256: hash(bytes), width, height, include, ignore };
  await writeFile(output, JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { output, compared, total: width * height };
}

if (isMain(import.meta)) {
  try {
    const result = await createRegions(process.argv.slice(2));
    if (result) console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.code === 'EEXIST' ? 'A region file already exists. Review it before replacing it.' : error.message);
    process.exitCode = 2;
  }
}
