import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';
import { object } from './protocol';
import { boundedRead, localFile } from './replay-evidence';

export interface HapPreparation {
  file: string;
  bundleId: string;
  versionCode: number;
  sha256: string;
  replace: boolean;
}

const digest = /^[a-f0-9]{64}$/;
export async function readHapSetting(raw: unknown): Promise<HapPreparation> {
  if (!object(raw) || Object.keys(raw).some(k => !['file', 'bundleId', 'versionCode', 'sha256', 'replace'].includes(k)) ||
      typeof raw.file !== 'string' || !path.isAbsolute(raw.file) || /^[\\/]{2}/.test(raw.file) || !/\.hap$/i.test(raw.file) ||
      /[\0\r\n]/.test(raw.file) || typeof raw.bundleId !== 'string' || !/^[a-zA-Z]\w*(?:\.\w+)+$/.test(raw.bundleId) ||
      typeof raw.versionCode !== 'number' || !Number.isSafeInteger(raw.versionCode) || raw.versionCode <= 0 ||
      typeof raw.sha256 !== 'string' || !digest.test(raw.sha256.toLowerCase()) ||
      (raw.replace !== undefined && typeof raw.replace !== 'boolean')) {
    throw new Error('请在用户设置 harmonyosRecorder.hapPreparation 填写本机 HAP 绝对路径 file、bundleId、versionCode 和 sha256。');
  }
  const file = path.normalize(raw.file);
  if (!(await fs.lstat(file).catch(() => undefined))?.isFile()) throw new Error('HAP 不存在或不是普通文件，请核对本机用户设置。');
  return { file, bundleId: raw.bundleId, versionCode: raw.versionCode, sha256: raw.sha256.toLowerCase(), replace: raw.replace === true };
}

export function hapArgs(config: HapPreparation | undefined, artifacts: string): string[] {
  if (!config) return [];
  return ['--harmonyos-prepare-hap', config.file, '--harmonyos-hap-bundle', config.bundleId,
    '--harmonyos-hap-version-code', String(config.versionCode), '--harmonyos-hap-sha256', config.sha256,
    '--harmonyos-hap-receipts', path.join(artifacts, 'hap-receipts'),
    ...(config.replace ? ['--harmonyos-hap-replace'] : [])];
}

export class HapReceiptError extends Error {}

export async function verifyHapReceipt(artifacts: string, deviceId: string, config: HapPreparation): Promise<void> {
  try {
    const file = await localFile(artifacts, 'hap-receipts/device-1.json');
    if (!file) throw new HapReceiptError();
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await boundedRead(file, 16 * 1024));
    const item: unknown = JSON.parse(raw);
    // In v1 the receipt is a flat object. JSON.parse alone silently takes the last duplicate key.
    if (object(item) && Object.keys(item).length === 13 &&
        !parseDocument(raw, { schema: 'json', uniqueKeys: true, prettyErrors: false }).errors.length &&
        item.protocol === 'maestro.harmonyos.app-preparation' && item.schemaVersion === 1 &&
        item.deviceIndex === 1 && item.deviceIdSha256 === createHash('sha256').update(deviceId).digest('hex') &&
        item.bundleId === config.bundleId && item.versionCode === config.versionCode && item.sha256 === config.sha256 &&
        item.status === 'installed' && item.cleanup === 'complete' && item.exitCode === 0 && item.accepted === true &&
        item.errorCode === null && typeof item.installationId === 'string' && digest.test(item.installationId)) return;
  } catch { /* A claimed success without its exact device receipt is unconfirmed. */ }
  throw new HapReceiptError('CLI 返回成功，但 HAP 准备回执缺失或与本次设备和应用不符。请检查 hap-receipts/device-1.json。');
}
