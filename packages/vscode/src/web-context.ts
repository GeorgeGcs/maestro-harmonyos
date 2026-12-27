const reasons = {
  NO_WEB: '本次原生布局中没有目标应用的 Web 控件。请核对当前页面。',
  NOT_CONFIGURED: '只使用系统控件树。核对网页前，需为调试应用配置 ArkWeb 端口、包名、WebView ID 和完整网址。',
  CONFIG_INVALID: 'ArkWeb 绑定不完整。核对调试端口和包名，WebView ID 与页面网址应一起提供。',
  OTHER_APP: '调试配置的包名与当前应用不同，不读取网页。',
  TARGET_REQUIRED: '请同时指定 WebView ID 和页面网址，再核对网页。',
  NOT_FOUND: '未找到配置的 WebView ID。切页后请检查目标并刷新。',
  AMBIGUOUS: '多个 Web 控件使用同一目标 ID，无法确定当前页面。请给它们分配不同的 ID。',
  WINDOW_UNKNOWN: '无法确认目标 Web 控件所属窗口，暂不读取网页。',
  READY: '已找到指定的原生 Web 控件，尚未核对网页。',
};

const checks = {
  VERIFIED: '核对时应用进程、转发、页面网址和文档标记一致。切页后请刷新重查，回放会独立核验。',
  PROCESS_UNVERIFIED: '未能确定唯一的应用进程。请确认调试应用在前台。',
  FORWARD_UNVERIFIED: '转发与当前进程不匹配。应用重启后请按新的进程重新建立转发。',
  PAGE_UNVERIFIED: '无法核对唯一页面。请检查是否已启用调试、完整网址和页面的 maestro-webview-id 标记。',
  UNAVAILABLE: '暂时不能核对网页。请检查调试连接和设备状态。',
};

export interface WebContext {
  version: 1;
  status: keyof typeof reasons;
  windows: number;
  views: number;
  matches: number;
  window: number;
  view: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100000;
}

// Keep native controls usable on older bridges. Only pass ordinals and known states to the webview.
export function webContext(value: unknown): WebContext | undefined {
  if (!record(value)) return;
  const { version, status, windows, views, matches, window, view } = value;
  if (version !== 1 || typeof status !== 'string' || !Object.hasOwn(reasons, status) ||
      !count(windows) || !count(views) || !count(matches) || !count(window) || !count(view) ||
      window > windows || view > views || matches > views ||
      (status === 'READY' && (window === 0 || view === 0 || matches !== 1)) ||
      (status === 'AMBIGUOUS' && matches < 2)) return;
  return { version, windows, views, matches, window, view, status: status as WebContext['status'] };
}

export function webHint(context: WebContext | undefined, snapshotId: string | undefined, result?: unknown) {
  if (!context) return;
  const { views, windows, window, view, matches, status } = context;
  const title = windows ? `原生窗口 ${windows} 个 · Web 控件 ${views} 个` : `Web 控件 ${views} 个`;
  let detail = reasons[status];
  if (status === 'READY') {
    const checked = snapshotId && record(result) && result.snapshotId === snapshotId &&
      typeof result.status === 'string' && Object.hasOwn(checks, result.status);
    if (checked) detail = checks[result.status as keyof typeof checks];
    return { inspect: true, title: `窗口 ${window}/${windows} · Web 控件 ${view}/${views}`, detail };
  }
  return { inspect: false, title: matches > 1 ? `${title} · 目标命中 ${matches} 个` : title, detail };
}
