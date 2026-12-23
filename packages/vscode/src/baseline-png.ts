import { parentPort, workerData } from 'node:worker_threads';
import { createInflate } from 'node:zlib';
import { boundedRead } from './replay-evidence';

const { PNG } = require('pngjs') as {
  PNG: { sync: { read(bytes: Buffer, options: { checkCRC: boolean }): { width: number; height: number; data: Buffer } } };
};

// pngjs 7's non-interlaced reader can stop when the pixel buffer is full, before
// zlib reports a corrupt stream. Its interlaced reader inflates without a size limit.
// Check the complete compressed stream with a bounded, streaming inflate first.
async function inspect(): Promise<'valid' | 'invalid' | 'limit'> {
  const bytes = await boundedRead(workerData.file, workerData.maxPngBytes);
  if (bytes.length < 57 || bytes.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
      bytes.subarray(-12).toString('hex') !== '0000000049454e44ae426082') return 'invalid';
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height) return 'invalid';
  const pixels = width * height, pixelBytes = bytes[24] === 16 ? 8 : 4;
  if (width > 16384 || height > 16384 || pixels * pixelBytes > 64 * 1024 * 1024) return 'limit';

  const data: Buffer[] = [];
  let paletteBytes = 0, chunks = 0;
  for (let offset = 33; offset < bytes.length - 12;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const end = offset + 12 + length;
    // A second header could bypass the dimensions used for the allocation budget.
    if (end > bytes.length - 12 || type === 'IHDR' || type === 'IEND' || ++chunks > 65536) return 'invalid';
    if (type === 'PLTE' && (paletteBytes += length) > 768) return 'invalid';
    if (type === 'IDAT') data.push(bytes.subarray(offset + 8, end - 4));
    offset = end;
  }
  const compressed = Buffer.concat(data);
  const inflater = createInflate();
  inflater.end(compressed);
  let decoded = 0;
  for await (const block of inflater) {
    decoded += block.length;
    // Allow one filter byte and partial-byte padding per row in each Adam7 pass.
    if (decoded > pixels * pixelBytes + height * 14) return 'invalid';
  }
  if (!decoded || inflater.bytesWritten !== compressed.length) return 'invalid';
  const image = PNG.sync.read(bytes, { checkCRC: true });
  return image.width === width && image.height === height && image.data.length === pixels * 4 ? 'valid' : 'invalid';
}

inspect().then(result => parentPort!.postMessage(result), () => parentPort!.postMessage('invalid'));
