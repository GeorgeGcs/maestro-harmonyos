// Shared by the offline exporter and the packaged VS Code extension.
// Consume only a verified transport-<stepId>.log. Never use process_started
// or a layout read as evidence that an input completed.
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const eventLine = /^step=(0|[1-9]\d{0,8}) (.+)$/;
const inputLine = /^input=([1-9]\d{0,8}) kind=([A-Z0-9_]{1,64}) (hdc=requested|receipt=confirmed|receipt=rejected|receipt=unknown)$/;
const layoutLine = /^layout=([1-9]\d{0,8}) (rpc=ok|rpc=missing_accessibility|rpc=failed reason=[\w.-]{1,160} policy=(?:fallback|required)|hdc=(?:ok|failed) route=(?:direct|fallback|rpc_missing_accessibility|rpc_budget_too_small))$/;
export const transportLimit = 32 * 1024;
const focusLine = /^launch=focus dispatchMs=(\d{1,9}) firstFocusMs=(missing|\d{1,9}) waitMs=(\d{1,9}) samples=(\d{1,9}) timeouts=(\d{1,9}) readErrors=(\d{1,9}) reactivated=(true|false) stable=(true|false)$/;

export function stepDurationMs(start, finish) {
  if (start?.event !== 'stepStarted' || !['stepFinished', 'stepInterrupted'].includes(finish?.event) ||
      !nonnegative(finish.executionSequence) || start.executionSequence !== finish.executionSequence ||
      !start.stepId || start.stepId !== finish.stepId || !start.flowExecutionId || start.flowExecutionId !== finish.flowExecutionId ||
      !nonnegative(start.elapsedNanos) || !nonnegative(finish.elapsedNanos) || finish.elapsedNanos < start.elapsedNanos) return null;
  return Math.round((finish.elapsedNanos - start.elapsedNanos) / 1e6);
}

export function summarizeTransport(text, sequence) {
  const counts = {
    rpcOk: 0, rpcFailed: 0, hdcOk: 0, hdcFailed: 0, fallbackOk: 0, fallbackFailed: 0,
    requested: 0, confirmed: 0, rejected: 0, unknown: 0, missing: 0, retryTaps: 0,
    omitted: 0, incomplete: false,
  };
  const invalid = () => ({ available: false, incomplete: true });
  if (!text || text.length > transportLimit) return invalid();
  const lines = text.trimEnd().split(/\r?\n/);
  if (!lines.length || lines.length > 49) return invalid();
  const inputs = new Map(), layouts = new Map();
  let expected = nonnegative(sequence) ? sequence : undefined;
  for (const line of lines) {
    const match = eventLine.exec(line);
    if (!match) { counts.incomplete = true; continue; }
    const step = Number(match[1]);
    expected ??= step;
    if (step !== expected) return invalid();
    const event = match[2];
    const omitted = /^omitted=([1-9]\d{0,8})$/.exec(event);
    if (omitted) {
      counts.incomplete = true;
      counts.omitted = Number(omitted[1]);
      continue;
    }
    if (event === 'tap=retry reason=no_change') { counts.retryTaps++; continue; }
    if (event === 'focus=separate_queries') { counts.separateFocusQueries = true; continue; }
    const focus = focusLine.exec(event);
    if (focus) {
      const firstFocusMs = focus[2] === 'missing' ? null : Number(focus[2]);
      const waitMs = Number(focus[3]), samples = Number(focus[4]), stable = focus[8] === 'true';
      if (counts.launch || (firstFocusMs !== null && (firstFocusMs > waitMs || !samples)) ||
          (stable && (firstFocusMs === null || samples < 2))) return invalid();
      counts.launch = { dispatchMs: Number(focus[1]), firstFocusMs, waitMs, samples,
        timeouts: Number(focus[5]), readErrors: Number(focus[6]), reactivated: focus[7] === 'true', stable };
      continue;
    }
    if (/^kind=[A-Z0-9_]{1,64} hdc=process_started callId=[\da-f-]{36}$/.test(event)) continue;
    const input = inputLine.exec(event);
    if (input) {
      const [, id, kind, action] = input;
      const state = inputs.get(id) ?? { kind, requested: false, receipt: null };
      if (state.kind !== kind) return invalid();
      if (action === 'hdc=requested') {
        if (state.requested || state.receipt) return invalid();
        state.requested = true;
        counts.requested++;
      } else {
        if (state.receipt) return invalid();
        state.receipt = action.slice('receipt='.length);
        counts[state.receipt]++;
        if (!state.requested) counts.incomplete = true;
      }
      inputs.set(id, state);
      continue;
    }
    const layout = layoutLine.exec(event);
    if (!layout) { counts.incomplete = true; continue; }
    const [, id, action] = layout;
    const prior = layouts.get(id);
    const accessibilityFallback = action.endsWith('route=rpc_missing_accessibility');
    if (prior && !(prior === 'fallback' && action.endsWith('route=fallback')) &&
        !(prior === 'noAccessibility' && accessibilityFallback)) return invalid();
    if (action.startsWith('rpc=')) {
      if (action === 'rpc=ok') counts.rpcOk++;
      else {
        counts.rpcFailed++;
        if (action === 'rpc=missing_accessibility') counts.rpcReason = 'accessibility';
        else if (action.includes(' reason=rpc_read_failed_HdcTimeoutException ')) counts.rpcReason = 'timeout';
        else if (action.includes(' reason=rpc_read_failed_UitestLayoutException ')) counts.rpcReason = 'invalid';
      }
      layouts.set(id, action === 'rpc=missing_accessibility' ? 'noAccessibility' :
        action.endsWith('policy=fallback') ? 'fallback' : 'done');
    } else {
      const ok = action.startsWith('hdc=ok ');
      if (ok) counts.hdcOk++;
      else counts.hdcFailed++;
      if (accessibilityFallback) {
        counts.rpcReason = 'accessibility';
        if (ok) counts.fallbackOk++;
        else counts.fallbackFailed++;
      } else if (action.endsWith('route=fallback')) {
        if (prior !== 'fallback') counts.incomplete = true;
        else if (ok) counts.fallbackOk++;
        else counts.fallbackFailed++;
      }
      layouts.set(id, 'done');
    }
  }
  for (const input of inputs.values()) if (!input.receipt) counts.missing++;
  if ([...layouts.values()].includes('fallback') || counts.missing) counts.incomplete = true;
  if (!inputs.size && !layouts.size && !counts.retryTaps && !counts.launch) return invalid();
  return { available: true, ...counts };
}

export function transportNotes(t) {
  if (!t) return [];
  if (!t.available) return ['通道记录不完整或与当前步骤不符，无法确认设备动作。请先核对现场。'];
  const notes = [];
  if (t.launch) {
    const l = t.launch;
    notes.push('启动命令 ' + l.dispatchMs + ' ms，首次焦点' +
      (l.firstFocusMs === null ? '未确认' : ' ' + l.firstFocusMs + ' ms') +
      '，焦点等待共 ' + l.waitMs + ' ms，' + (l.stable ? '已连续确认' : '未确认稳定') + '。');
  }
  if (t.unknown || t.missing) notes.push(`设备执行结果未知。回执未知 ${t.unknown} 次，缺少回执 ${t.missing} 次。重跑前请先核对应用状态，避免重复操作。`);
  if (t.rejected) notes.push(`设备命令返回失败 ${t.rejected} 次，请检查该步的错误和通道日志。`);
  if (t.requested || t.confirmed) notes.push(`设备操作请求 ${t.requested} 次，收到成功回执 ${t.confirmed} 次。页面结果以断言为准。`);
  if (t.retryTaps) notes.push(`未检测到变化，触发点击重试 ${t.retryTaps} 次。`);
  if (t.rpcOk || t.rpcFailed || t.hdcOk || t.hdcFailed) {
    notes.push(`读取控件树 · RPC 成功 ${t.rpcOk} 次，失败 ${t.rpcFailed} 次 · HDC 成功 ${t.hdcOk} 次，失败 ${t.hdcFailed} 次。`);
  }
  if (t.rpcReason === 'timeout') notes.push('RPC 取树超时。检查设备负载和转发连接。');
  if (t.rpcReason === 'invalid') notes.push('RPC 返回的控件树格式无效。');
  if (t.rpcReason === 'accessibility') notes.push('当前 RPC 未提供所需的无障碍字段。');
  if (t.fallbackOk || t.fallbackFailed) notes.push(`RPC 失败后改用 HDC 读取控件树，成功 ${t.fallbackOk} 次，失败 ${t.fallbackFailed} 次。切换读取通道不会重发点击。`);
  if (t.incomplete) notes.push((t.omitted ? `日志头部省略了 ${t.omitted} 条记录。` : '部分记录缺失或无法识别。') + '次数仅覆盖可核对的记录。');
  return notes;
}
