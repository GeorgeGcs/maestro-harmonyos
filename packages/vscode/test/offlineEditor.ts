import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

export async function testOfflineEditor(workspace: string) {
  if (process.env.MAESTRO_TEST_FLOW_CHECK !== '1') return;
  const folder = await fs.mkdtemp(path.join(workspace, 'offline-'));
  const suite = vscode.Uri.file(path.join(folder, 'suite 目录 🚦'));
  const main = vscode.Uri.joinPath(suite, 'main.yaml');
  const child = vscode.Uri.file(path.join(folder, 'child.yaml'));
  const header = 'appId: org.example.demo\n---\n';
  await fs.mkdir(suite.fsPath);
  await fs.writeFile(main.fsPath, header + '- runFlow: ../child.yaml\n- assertScreenshot: missing.png\n');
  await fs.writeFile(child.fsPath, header + '- runScript: missing.js\n- assertScreenshot: missing2.png\n');
  const problems = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter(item => item.source === 'Maestro');
  const command = 'harmonyosRecorder.checkSyntax';
  // An ANSI launcher can turn the surrogate pair into two wildcards and select demo01.yaml.
  const selected = vscode.Uri.file(path.join(folder, 'demo💡.yaml'));
  const sibling = vscode.Uri.file(path.join(folder, 'demo01.yaml'));
  await fs.writeFile(selected.fsPath, header + '- assertVisble: Wrong\n');
  await fs.writeFile(sibling.fsPath, header + '- back\n');
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(selected));
  await vscode.commands.executeCommand(command);
  assert.deepEqual(problems(selected).map(d => d.code), ['FLOW_SYNTAX']);
  assert.deepEqual(problems(sibling), []);
  console.log('PASS: checking a Unicode filename never substitutes a matching sibling.');
  const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(main));
  await vscode.commands.executeCommand(command);
  assert.deepEqual(problems(main).map(d => d.code), ['MISSING_SCREENSHOT']);
  assert.deepEqual(problems(child).map(d => [d.code, d.range.start.line, d.range.start.character, d.severity]), [
    ['MISSING_SCRIPT', 2, 2, vscode.DiagnosticSeverity.Error],
    ['MISSING_SCREENSHOT', 3, 2, vscode.DiagnosticSeverity.Error],
  ]);
  const extension = vscode.extensions.getExtension('HarmonyPandaWorkshop.maestro-harmonyos-recorder')!;
  const { InteractiveRun }: typeof import('../src/interactive-run') =
    require(path.join(extension.extensionPath, 'dist', 'src', 'interactive-run.js'));
  const run = new InteractiveRun({
    root: workspace, input: { flowPath: main.fsPath },
    connection: { deviceId: 'offline-fixture', appId: '', artifactsDir: workspace },
    tools: { cliDirectory: process.env.MAESTRO_TEST_CLI_DIRECTORY!, javaPath: '', hdcPath: path.join(folder, 'no-hdc') },
  }, () => {}, () => {}, () => false);
  await run.execute();
  assert.equal(run.status, '失败');
  assert.equal(run.notStarted, true, run.failureReason);
  assert.equal(run.releaseConfirmed, false);
  assert.equal(await run.canReuseDevice(), true);
  console.log('PASS: an offline CLI block permits retry with no device session or release receipt.');
  const replace = async (text: string) => {
    assert.ok(await editor.edit(edit => edit.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), header + text)));
    assert.ok(await editor.document.save());
    await vscode.commands.executeCommand(command, suite);
  };
  await replace('- assertScreenshot: ${BASELINE}.png\n');
  assert.deepEqual(problems(child), []);
  assert.deepEqual(problems(main).map(d => [d.code, d.severity]), [['DYNAMIC_REFERENCE', vscode.DiagnosticSeverity.Warning]]);
  await replace('- launchApp\n');
  assert.deepEqual(problems(main), []);
  assert.equal(await run.canReuseDevice(), true);
  const retry = new InteractiveRun(run.request, () => {}, () => {}, () => false);
  await retry.execute();
  assert.ok(retry.attempt && retry.attempt.attemptId !== run.attempt?.attemptId);
  assert.equal(retry.notStarted, false);
  assert.match(retry.failureReason ?? '', /hdc|device/i, 'The corrected file reaches the intentionally unavailable HDC executable.');
  console.log('PASS: multi-file diagnostics, per-line positions, suite checks, dynamic warnings and stale child removal.');
}
