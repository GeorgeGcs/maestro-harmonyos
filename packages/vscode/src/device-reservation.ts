import { BridgeError } from './bridge';
import { object, parseDevices, Transport } from './protocol';

const messages = {
  available: '可用 · 开始时再次核对',
  busy: '忙碌 · 已有本机任务在运行',
  offline: '离线 · 请确认连接与调试授权',
  recovery: '待核查 · 先处理上次会话或 CI 占用',
  touchRecovery: '待核查 · 选中后先核对上次触摸录制',
  unknown: '待核查 · 无法读取设备状态',
  legacy: '旧版 CLI · 启动时检查设备',
};
export type DeviceChoice = { label: string; description: string; status: keyof typeof messages };

function unsupported(error: unknown): boolean {
  return error instanceof BridgeError && error.code === 'UNKNOWN_METHOD';
}

/** Status is informational. Only the matching CLI session or touch reservation owns a device. */
export async function queryDeviceChoices(bridge: Transport, requireDebug = false): Promise<DeviceChoice[]> {
  let legacy = false;
  const reply = await bridge.request('deviceStates').catch(async error => {
    if (!unsupported(error)) throw error;
    legacy = true;
    return bridge.request('devices');
  });
  if (requireDebug && (!object(reply) || reply.flowDebugVersion !== 1)) {
    throw new Error('当前 CLI 未确认支持 Flow 调试，请配置与插件配套的 CLI。普通运行仍可使用。');
  }
  const seen = new Set<string>();
  return parseDevices(reply).map(entry => {
    if (seen.has(entry.id)) throw new Error('设备列表中出现重复的设备标识。');
    seen.add(entry.id);
    const status = legacy ? 'legacy' : ('status' in entry ? entry.status : undefined);
    if (typeof status !== 'string' || !Object.hasOwn(messages, status) || !legacy && status === 'legacy') {
      throw new Error('设备状态无效，请重新查询。');
    }
    const key = status as keyof typeof messages;
    return {label: entry.id, status: key, description: messages[key]};
  });
}

export function requireSelectable(device: DeviceChoice, ownDevice?: string): string {
  if (device.status === 'available' || device.status === 'legacy' || device.status === 'touchRecovery' ||
      (device.status === 'busy' && device.label === ownDevice)) return device.label;
  throw new Error(device.description);
}

const tokenPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export interface TouchReservation {
  token: string;
  release(): Promise<void>;
  abandon(): void;
}

/**
 * Hold one bridge for the entire HDC recording, including archive/cleanup. EOF is
 * deliberately different from a verified release. No agent or Flow owns this pipe.
 */
export async function reserveTouch(
  bridge: Transport, deviceId: string, record: boolean,
  recover: (previous?: string) => Promise<void>,
  onLost?: (error: Error) => void,
): Promise<TouchReservation | undefined> {
  let reply: unknown;
  try { reply = await bridge.request('touchAcquire', {deviceId}); }
  catch (error) {
    if (!unsupported(error)) throw error;
    if (record) throw new Error('请更新配套 CLI 后再直接录制触摸。旧版仍可使用截图点选和导入已有记录。');
    await recover();
    return;
  }
  if (!object(reply) || reply.deviceId !== deviceId || typeof reply.token !== 'string' || !tokenPattern.test(reply.token) ||
      (reply.previous != null && (typeof reply.previous !== 'string' || !tokenPattern.test(reply.previous)))) {
    throw new Error('未能确认触摸录制的设备归属。');
  }
  const token = reply.token;
  let lost: Error | undefined;
  let done = false;
  const stopListening = bridge.onTerminated?.(error => {
    if (!done) { lost = error; onLost?.(error); }
  });
  const abandon = () => { done = true; stopListening?.(); };
  const release = async () => {
    if (lost) throw lost;
    if (done) throw new Error('触摸占用已结束。');
    const response = await bridge.request('touchRelease', {token});
    if (!object(response) || response.released !== true) throw new Error('触摸录制的设备释放未确认。');
    abandon();
  };
  try {
    if (lost) throw lost;
    await recover(reply.previous as string | undefined ?? undefined);
    if (lost) throw lost;
    if (!record) { await release(); return; }
    const result = await bridge.request('touchArm', {token});
    if (lost) throw lost;
    if (!object(result) || result.armed !== true) throw new Error('设备尚未允许触摸录制。');
    return { token, release, abandon };
  } catch (error) {
    abandon();
    throw error;
  }
}
