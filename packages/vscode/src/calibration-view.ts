import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { calibrationQuery, CalibrationReport, parseThreshold } from './visual-calibration';
import { inspectCalibration, ToolSettings } from './launcher';

export async function pickCalibration(context: vscode.ExtensionContext, settings: (uri: vscode.Uri) => ToolSettings) {
  if (!vscode.workspace.isTrusted) throw new Error('请先信任当前工作区。');
  const select = (title: string, defaultUri?: vscode.Uri, many = true) =>
    vscode.window.showOpenDialog({ defaultUri, title, filters: { PNG: ['png'] }, canSelectMany: many });
  const [base] = await select('选择基准 PNG', undefined, false) ?? [];
  if (!base) return;
  const folder = vscode.workspace.getWorkspaceFolder(base);
  if (!folder || base.scheme !== 'file') throw new Error('请在本地工作区内选择基准图。');
  const directory = vscode.Uri.joinPath(base, '..');
  const normal = await select('选择应该通过的正常样本，可多选', directory);
  if (!normal?.length) return;
  const changed = await select('选择应该检出的变更样本，可多选', directory);
  if (!changed?.length) return;
  if ([...normal, ...changed].some(uri => uri.scheme !== 'file' ||
      vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() !== folder.uri.toString())) {
    throw new Error('所有图片必须位于同一个本地工作区。');
  }
  const raw = await vscode.window.showInputBox({
    title: '当前断言阈值 (%)', value: '95',
    prompt: '请确认所有 PNG 来自同一环境、主题和裁剪区域。只读分析，结果页可以试算其他数值。',
    validateInput: text => parseThreshold(text) === undefined ? '请输入 0 到 100 之间的数字。' : undefined,
  });
  if (raw === undefined) return;
  const root = folder.uri.fsPath;
  const query = calibrationQuery(root, base.fsPath, normal.map(f => f.fsPath), changed.map(f => f.fsPath), parseThreshold(raw)!);
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: '正在核对视觉样本', cancellable: true },
    async (_, token) => {
      const job = new AbortController();
      const cancel = token.onCancellationRequested(() => job.abort());
      try {
        const report = await inspectCalibration(root, settings(base), query, job.signal);
        if (!job.signal.aborted) context.subscriptions.push(showCalibration(context.extensionUri, report));
      } catch (error) {
        if (!job.signal.aborted) throw error;
      } finally { cancel.dispose(); }
    });
}

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export function showCalibration(extensionUri: vscode.Uri, report: CalibrationReport) {
  const media = vscode.Uri.joinPath(extensionUri, 'media');
  const panel = vscode.window.createWebviewPanel('harmonyosRecorder.calibration', '视觉断言校准', vscode.ViewColumn.Active, {
    enableScripts: true, localResourceRoots: [media], enableCommandUris: false,
  });
  const { webview } = panel;
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'calibration.css'));
  const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'calibration.js'));
  const nonce = randomBytes(18).toString('base64');
  const range = report.range;
  const samples = report.samples.map(s =>
    `<tr data-group="${s.group}" data-match="${s.matchPercent}">
      <td><span>${s.group === 'normal' ? '正常' : '已知变更'}</span><br><code>${escape(s.file)}</code></td>
      <td>${s.differentPixels.toLocaleString('zh-CN')}</td>
      <td><strong>${s.matchPercent}%</strong></td>
      <td class="outcome">${s.matched ? '通过' : '检出变化'}</td>
      <td><details><summary>查看差异</summary>
        <img src="data:image/png;base64,${s.maskPng}" alt="${escape(s.file)} 与基准的差异，白色表示变化"></details></td>
    </tr>`).join('');
  webview.html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src data:; script-src 'nonce-${nonce}'">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="${css}"><title>视觉断言校准</title></head><body>
    <main><h1>视觉断言校准</h1>
    <p>基准 <code>${escape(report.baseline)}</code> · ${report.width} × ${report.height} · ${report.samples.length} 张样本</p>
    ${report.comparedPixels ? `<p>实际比较 ${report.comparedPixels} / ${report.width * report.height} 像素 · 区域文件 ${escape(report.regionsSha256!.slice(0, 12))}</p>` : ''}
    <section><h2>${range ? '能区分这两组样本的阈值' : '没有能区分两组样本的阈值'}</h2>
    ${range ? `<p class="range">${range.lowerExclusive}% &lt; 阈值 ≤ ${range.upperInclusive}%</p>
    <p>匹配率等于阈值时断言通过。此区间只对当前样本成立。</p>` :
    '<p>两组匹配率重叠。请检查裁剪区域，缩小 cropOn 范围，或补充文字和控件状态断言。</p>'}
    </section>
    <form><label for="threshold">试算阈值 (%)</label>
      <input id="threshold" type="number" step="any" min="0" max="100" required value="${report.threshold}">
      <button type="reset">恢复 ${report.threshold}%</button></form>
    <p id="result" role="status" aria-live="polite"></p>
    <div class="scroll"><table><thead><tr><th>样本</th><th>变化像素</th><th>匹配率</th><th>试算结果</th><th>差异图</th></tr></thead>
    <tbody>${samples}</tbody></table></div>
    <p>白色为计入变化的像素。试算在本地完成，不会修改 YAML 或基准图。请分开校准不同设备、主题和裁剪区域。</p></main>
    <script nonce="${nonce}" src="${script}"></script></body></html>`;
  return panel;
}
