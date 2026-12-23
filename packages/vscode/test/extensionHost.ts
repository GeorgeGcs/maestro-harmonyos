import * as vscode from 'vscode';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { randomUUID } from 'node:crypto';
import { assertSavedFlowInputs, saveRecordedFlow } from '../src/extension';
import { testOfflineEditor } from './offlineEditor';

async function testSaveRecordedFlow(workspace: vscode.Uri): Promise<void> {
  const uri = vscode.Uri.joinPath(workspace, `recorded-${randomUUID()}.yaml`);
  const initial = 'appId: org.example.app\n---\n- launchApp\n';
  const recorded = initial + '- assertVisible: Welcome\n';
  try {
    await saveRecordedFlow(uri, initial);
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document);
    assert.equal(await editor.edit(edit => edit.insert(new vscode.Position(3, 0), '# local draft\n')), true);
    assert.equal(document.isDirty, true);
    const saveError = await saveRecordedFlow(uri, recorded).then(() => undefined, error => error);
    assert.equal(await fs.readFile(uri.fsPath, 'utf8'), initial, 'A dirty destination must keep its original disk contents');
    assert.match(String(saveError), /未保存/);
    assert.match(document.getText(), /# local draft/);
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'maestro-editor-save-'));
    try {
      const alias = path.join(temporary, 'opened');
      await fs.symlink(workspace.fsPath, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const otherName = vscode.Uri.file(path.join(alias, path.basename(uri.fsPath)));
      await assert.rejects(saveRecordedFlow(otherName, recorded), /未保存/);
      await assert.rejects(assertSavedFlowInputs(otherName.fsPath), /请先保存/);
      assert.equal(await fs.readFile(uri.fsPath, 'utf8'), initial);
      assert.match(document.getText(), /# local draft/);
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
    assert.equal(await document.save(), true);
    const other = await vscode.workspace.openTextDocument({ language: 'yaml', content: '# unrelated draft' });
    await vscode.window.showTextDocument(other, { viewColumn: vscode.ViewColumn.Beside });
    await saveRecordedFlow(uri, recorded);
    assert.equal(other.getText(), '# unrelated draft');
    assert.equal(await fs.readFile(uri.fsPath, 'utf8'), recorded);
    assert.equal(document.getText(), recorded, 'The open editor must show the saved recording');
    assert.equal(document.isDirty, false);
    await saveRecordedFlow(uri, recorded);
    assert.equal(document.isDirty, false);
  } finally {
    await fs.rm(uri.fsPath, { force: true });
  }
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension('HarmonyPandaWorkshop.maestro-harmonyos-recorder');
  assert.ok(extension, 'Development extension is available');
  const api = await extension.activate();
  assert.equal(extension.isActive, true);
  const commands = await vscode.commands.getCommands(true);
  for (const name of ['open', 'connect', 'save', 'replay', 'stop', 'checkSyntax', 'checkReadiness', 'saveBaseline']) assert.ok(commands.includes(`harmonyosRecorder.${name}`));
  await vscode.commands.executeCommand('harmonyosRecorder.open');
  assert.deepEqual(api.getStatus(), { panelOpen: true, connected: false, busy: false, steps: 0 });
  const yaml = await vscode.workspace.openTextDocument({ language: 'yaml', content: 'appId: org.example.app\n---\n- launchApp\n' });
  assert.equal(yaml.languageId, 'yaml');
  await vscode.commands.executeCommand('harmonyosRecorder.stop');
  assert.equal(api.getStatus().connected, false);
  console.log('PASS: extension activation, command registration, Webview creation, YAML language, and stop. No device operations.');

  await testSaveRecordedFlow(vscode.workspace.workspaceFolders![0].uri);
  console.log('PASS: saving a new Flow, protecting an unsaved editor and replacing a saved Flow.');

  const distribution = process.env.MAESTRO_TEST_CLI_DIRECTORY;
  if (!distribution) return;
  const workspace = vscode.workspace.workspaceFolders![0].uri;
  const settings = vscode.workspace.getConfiguration('harmonyosRecorder', workspace);
  const previousCli = settings.inspect<string>('cliDirectory')?.workspaceValue;
  const previousOnSave = settings.inspect<boolean>('checkSyntaxOnSave')?.workspaceValue;
  const file = await fs.mkdtemp(path.join(workspace.fsPath, 'maestro-syntax-'));
  const uri = vscode.Uri.file(path.join(file, 'flow.yaml'));
  try {
    await settings.update('cliDirectory', distribution, vscode.ConfigurationTarget.Workspace);
    await testOfflineEditor(workspace.fsPath);
    await settings.update('checkSyntaxOnSave', true, vscode.ConfigurationTarget.Workspace);
    await fs.writeFile(uri.fsPath, 'appId: org.example.app\n---\n- launchApp\n');
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document);
    const replace = async (flow: string) => {
      assert.equal(await editor.edit(edit => edit.replace(new vscode.Range(0, 0, document.lineCount, 0), flow)), true);
    };
    const problems = () => vscode.languages.getDiagnostics(uri).filter(item => item.source === 'Maestro');
    await replace('---\n"appId": org.example.app\n---\n- unknownMaestroCommand\n');
    assert.equal(await document.save(), true);
    const deadline = Date.now() + 30000;
    while (!problems().length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(problems()[0]?.range.start.line, 3);
    assert.match(problems()[0].message, /unknownMaestroCommand/);

    await replace('appId: org.example.app\n---\n- tap');
    assert.equal(problems().length, 0);
    let items = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(2, 5));
    assert.ok(items?.items.some(item => item.label === 'tapOn'));
    await replace('appId: org.example.app\n---\n  - launchApp\n  - ta');
    items = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(3, 6));
    assert.ok(items?.items.some(item => item.label === 'tapOn' && item.detail === 'Maestro'));
    assert.ok(items?.items.some(item => item.label === 'takeScreenshot' && item.detail === 'Maestro'));
    await replace("{name: 'Case #2', appId: org.example.app}\n---\n- ta");
    items = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(2, 4));
    assert.ok(items?.items.some(item => item.label === 'tapOn' && item.detail === 'Maestro'));
    await replace("example: 'sample {appId: org.example.app}'\n---\n- ta");
    items = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(2, 4));
    assert.ok(!items?.items.some(item => item.detail === 'Maestro'));
    await replace('appId: org.example.app\n---\n- hide');
    items = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(2, 6));
    assert.ok(items?.items.some(item => item.label === 'hideKeyboard' && item.insertText === 'hideKeyboard'));
    await replace('appId: org.example.app\n---\n- tapOn:\n    id: login\n    ');
    items = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(4, 4));
    assert.ok(items?.items.some(item => item.label === 'text'));
    assert.ok(!items?.items.some(item => item.label === 'id' && item.detail === 'Maestro'));
    await replace('appId: org.example.app\n---\n- launchApp\n');
    assert.equal(await document.save(), true);
  } finally {
    await settings.update('checkSyntaxOnSave', previousOnSave, vscode.ConfigurationTarget.Workspace);
    await settings.update('cliDirectory', previousCli, vscode.ConfigurationTarget.Workspace);
    await fs.rm(uri.fsPath, { force: true });
    await fs.rmdir(file);
  }
  console.log('PASS: real Maestro CLI syntax diagnostics on save, stale diagnostic removal, and YAML completions.');
}
