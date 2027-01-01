import * as path from 'node:path';
import { pathKey } from './file-path';
import type { CheckProcess } from './flow-check';
import { workspacePath } from './flow-impact';
import { object } from './protocol';

export type CalibrationQuery = { baseline: string; normal: string[]; changed: string[]; threshold: number; regions?: boolean };
export type CalibrationReport = {
  baseline: string; threshold: number; width: number; height: number; currentSeparates: boolean;
  comparedPixels?: number; regionsSha256?: string;
  range: { lowerExclusive: number; upperInclusive: number } | null;
  samples: Array<{
    file: string; group: 'normal' | 'changed'; matchPercent: number;
    differentPixels: number; matched: boolean; maskPng: string;
  }>;
};

function percent(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100;
}

export function parseThreshold(text: string) {
  const n = Number(text);
  if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(text.trim()) && percent(n)) return n;
}

export function calibrationQuery(root: string, baseline: string, normal: string[], changed: string[], threshold: number): CalibrationQuery {
  if (!percent(threshold)) throw new Error('阈值应在 0 到 100 之间。');
  if (!normal.length || !changed.length || normal.length + changed.length > 16) {
    throw new Error('正常和变更样本各选至少 1 张，两组合计最多 16 张。');
  }
  const names = new Set<string>();
  const relative = (file: string) => {
    const full = path.resolve(root, file);
    const name = path.relative(root, full).split(path.sep).join('/');
    if (!workspacePath(name) || !/\.png$/i.test(name)) throw new Error('请在同一个本地工作区选择 PNG。');
    const key = pathKey(full);
    if (names.has(key)) throw new Error('基准图和每张样本应来自不同文件。');
    names.add(key);
    return name;
  };
  return { baseline: relative(baseline), normal: normal.map(relative), changed: changed.map(relative), threshold };
}

function invalid(): never {
  throw new Error('无法核实校准结果。请检查 CLI 版本和图片后再试。');
}

function mask(value: unknown, width: number, height: number): value is string {
  if (typeof value !== 'string' || value.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]+=*$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length >= 57 && bytes.toString('base64') === value &&
    bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
    bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height && bytes[24] === 1 && bytes[25] === 0 &&
    bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082';
}

function dimension(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 16384;
}

export function parseCalibration(result: CheckProcess, query: CalibrationQuery): CalibrationReport {
  const files = [...query.normal, ...query.changed];
  if (result.code !== 0) {
    if (result.code !== 2) invalid();
    let error: unknown;
    try { error = JSON.parse(result.output); } catch {
      throw new Error('当前 CLI 未返回校准报告，请更新配套 CLI。原有截图断言仍可使用。');
    }
    if (!object(error) || typeof error.code !== 'string') invalid();
    const file = typeof error.file === 'string' && [query.baseline, ...files].includes(error.file) ? error.file : '';
    const reasons: Record<string, string> = {
      DUPLICATE: '基准图或样本重复', OUTSIDE_ROOT: '图片超出工作区', INVALID_PNG: '需要完整的静态 PNG',
      UNREADABLE: '图片不存在或无法读取', LIMIT: '图片或总像素数超限，请减少样本或缩小裁剪区域',
      REGIONS: '请核对基准 PNG 旁的 .regions.json、区域范围与图片摘要',
      SAMPLE_COUNT: '请检查样本数量', THRESHOLD: '阈值应在 0 到 100 之间',
    };
    if (error.code === 'SIZE_MISMATCH' && typeof error.message === 'string') {
      const sizes = /^Expected (\d+x\d+), found (\d+x\d+)\.$/.exec(error.message);
      if (sizes) throw new Error(`${file} 尺寸为 ${sizes[2]}，基准为 ${sizes[1]}。请使用相同设备和裁剪区域。`);
    }
    if (!Object.hasOwn(reasons, error.code)) invalid();
    throw new Error([file, reasons[error.code]].filter(Boolean).join(' · '));
  }
  let data: unknown;
  try { data = JSON.parse(result.stdout); } catch { invalid(); }
  if (!object(data) || data.protocol !== 'maestro.harmonyos.calibration' || data.schemaVersion !== 1 ||
      data.baseline !== query.baseline || data.threshold !== query.threshold ||
      !dimension(data.width) || !dimension(data.height) || !Array.isArray(data.samples) || data.samples.length !== files.length) invalid();
  const { width, height } = data;
  const area = width * height;
  if (area > 16_777_216 || area * (1 + files.length) > 67_108_864) invalid();
  const { comparedPixels, regionsSha256 } = data;
  if (query.regions) {
    if (typeof comparedPixels !== 'number' || !Number.isSafeInteger(comparedPixels) || comparedPixels < 1 ||
        comparedPixels > area || typeof regionsSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(regionsSha256)) invalid();
  } else if (comparedPixels !== undefined || regionsSha256 !== undefined) invalid();
  const pixels = typeof comparedPixels === 'number' ? comparedPixels : area;
  let lower = 0, upper = 100;
  const samples: CalibrationReport['samples'] = data.samples.map((sample, i) => {
    const group = i < query.normal.length ? 'normal' : 'changed';
    if (!object(sample) || sample.file !== files[i] || sample.group !== group || !percent(sample.matchPercent) ||
        typeof sample.differentPixels !== 'number' || !Number.isSafeInteger(sample.differentPixels) ||
        sample.differentPixels < 0 || sample.differentPixels > pixels ||
        sample.matchPercent !== 100 - sample.differentPixels / pixels * 100 ||
        sample.matched !== (sample.matchPercent >= query.threshold) || !mask(sample.maskPng, width, height)) invalid();
    if (group === 'normal') upper = Math.min(upper, sample.matchPercent);
    else lower = Math.max(lower, sample.matchPercent);
    return { file: files[i], group, matchPercent: sample.matchPercent, matched: sample.matched,
      differentPixels: sample.differentPixels, maskPng: sample.maskPng };
  });
  const currentSeparates = lower < query.threshold && query.threshold <= upper;
  if (currentSeparates !== data.currentSeparates || (lower < upper
    ? !object(data.range) || lower !== data.range.lowerExclusive || upper !== data.range.upperInclusive
    : data.range !== null)) invalid();
  return { baseline: query.baseline, threshold: query.threshold, width, height, currentSeparates, samples,
    ...(query.regions ? { comparedPixels: pixels, regionsSha256: String(regionsSha256) } : {}),
    range: lower < upper ? { lowerExclusive: lower, upperInclusive: upper } : null };
}
