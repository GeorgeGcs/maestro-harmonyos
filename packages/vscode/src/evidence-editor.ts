import * as vscode from 'vscode';
import { boundedRead, replayFileHash, ReplayEvidenceLink, verifiedEvidenceBytes, verifiedYamlLine } from './replay-evidence';

// The recorder and the Testing view must open the same verified step, even
// when the editor has a dirty copy of the source from an earlier run.
export async function openReplayLink(picked: ReplayEvidenceLink): Promise<void> {
  if (picked.comparison && !picked.sha256) throw new Error('截图比对缺少图像摘要。');
  const uri = vscode.Uri.file(picked.file);
  if (picked.offset === undefined) {
    if (picked.sha256 && /\.(?:txt|log|json)$/i.test(picked.file)) {
      const content = (await verifiedEvidenceBytes(picked)).toString('utf8');
      const document = await vscode.workspace.openTextDocument({ language: picked.file.endsWith('.json') ? 'json' : 'log', content });
      await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside });
      return;
    }
    if (picked.sha256 && replayFileHash(await boundedRead(picked.file, 4 * 1024 * 1024)) !== picked.sha256) {
      throw new Error('运行产物已改变。');
    }
    await vscode.commands.executeCommand('vscode.open', uri, vscode.ViewColumn.Beside);
    return;
  }
  const bytes = await boundedRead(picked.file, 4 * 1024 * 1024);
  const document = await vscode.workspace.openTextDocument(uri);
  const lineNo = picked.sha256 && verifiedYamlLine(bytes, document.getText(), picked.offset, picked.sha256);
  if (typeof lineNo !== 'number') throw new Error('运行时的 YAML 快照已改变。');
  const line = document.lineAt(lineNo);
  await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, selection: line.range });
}
