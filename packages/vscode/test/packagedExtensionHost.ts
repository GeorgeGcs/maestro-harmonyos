import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as vscode from 'vscode';
import type { assertSavedFlowInputs as savedFlowCheck } from '../src/extension';
import { testOfflineEditor } from './offlineEditor';

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension('HarmonyPandaWorkshop.maestro-harmonyos-recorder');
  assert.ok(extension, 'The packaged extension is available.');
  assert.equal(path.relative(extension.extensionPath, process.env.MAESTRO_TEST_PACKAGED_EXTENSION!), '');
  await extension.activate();
  const exporter = path.join(extension.extensionPath, 'dist', 'evidence-report', 'scripts', 'export-run-evidence.mjs');
  const { exportRunEvidence, buildEvidenceSummary } = await import(pathToFileURL(exporter).href);
  assert.equal(typeof exportRunEvidence, 'function');
  assert.equal(typeof buildEvidenceSummary, 'function');
  const layout = await import(pathToFileURL(path.join(path.dirname(exporter), 'step-layout.mjs')).href);
  assert.equal(typeof layout.stepLayout, 'function');
  const diagnostics = await import(pathToFileURL(path.join(path.dirname(exporter), 'step-diagnostics.mjs')).href);
  assert.equal(diagnostics.summarizeTransport('step=2 input=1 kind=INPUT_TAP hdc=requested', 2).missing, 1);
  console.log('PASS: the installed offline exporter loads all bundled modules.');
  const { assertSavedFlowInputs }: { assertSavedFlowInputs: typeof savedFlowCheck } =
    require(path.join(extension.extensionPath, extension.packageJSON.main));

  const workspace = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const { saveBaseline }: typeof import('../src/visual-baseline') =
    require(path.join(extension.extensionPath, 'dist', 'src', 'visual-baseline.js'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const broken = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVQA2mNk+A8AAQUBAWP5UNAAAAAASUVORK5CYII=', 'base64');
  const original = path.join(workspace, 'source.png'), baseline = path.join(workspace, 'baseline.png');
  await fs.writeFile(original, png);
  assert.equal(await saveBaseline(original, baseline, async () => false), true);
  await fs.writeFile(original, broken);
  await assert.rejects(saveBaseline(original, baseline, async () => true), /完整的 PNG/);
  assert.deepEqual(await fs.readFile(original), broken);
  assert.deepEqual(await fs.readFile(baseline), png);
  console.log('PASS: packaged offline PNG decoder rejects damaged image data before replacing the baseline.');
  const cases = path.join(workspace, 'cases');
  const shared = path.join(workspace, 'shared');
  await Promise.all([fs.mkdir(cases), fs.mkdir(shared)]);
  const header = 'appId: org.example.app\n---\n';
  const main = path.join(cases, 'main.yaml');
  const child = path.join(shared, 'child.yaml');
  const before = header + '- assertVisible: Saved text\n- runScript: prepare.js\n';
  const after = before.replace('Saved text', 'Edited text');
  await fs.writeFile(main, header + '- runFlow: ../shared/child.yaml\n');
  await fs.writeFile(child, before);
  const script = path.join(shared, 'prepare.js');
  await fs.writeFile(script, 'output.label = "saved";\n');

  const document = await vscode.workspace.openTextDocument(child);
  const editor = await vscode.window.showTextDocument(document);
  assert.equal(await editor.edit(edit => edit.replace(document.lineAt(2).range, '- assertVisible: Edited text')), true);
  assert.equal(document.isDirty, true);
  await assert.rejects(() => assertSavedFlowInputs(main), error =>
    error instanceof Error && error.message.includes('请先保存') && error.message.includes(child));
  assert.equal(await fs.readFile(child, 'utf8'), before);
  assert.equal(await document.save(), true);
  assert.equal(await fs.readFile(child, 'utf8'), after);
  await assert.doesNotReject(() => assertSavedFlowInputs(main));
  console.log('PASS: VSIX run guard rejects the dirty cross-directory child Flow and admits it after save.');

  const scriptDocument = await vscode.workspace.openTextDocument(script);
  const scriptEditor = await vscode.window.showTextDocument(scriptDocument);
  assert.ok(await scriptEditor.edit(edit => edit.replace(scriptDocument.lineAt(0).range, 'output.label = "edited";')));
  assert.ok(scriptDocument.isDirty);
  await assert.rejects(() => assertSavedFlowInputs(main), error =>
    error instanceof Error && error.message.includes(script));
  assert.equal(await fs.readFile(script, 'utf8'), 'output.label = "saved";\n');
  assert.ok(await scriptDocument.save());
  await assert.doesNotReject(() => assertSavedFlowInputs(main));
  const other = path.join(shared, 'unrelated.js');
  await fs.writeFile(other, 'output.value = 1;\n');
  const otherDocument = await vscode.workspace.openTextDocument(other);
  const otherEditor = await vscode.window.showTextDocument(otherDocument);
  assert.ok(await otherEditor.edit(edit => edit.insert(new vscode.Position(0, 0), '// draft\n')));
  assert.ok(otherDocument.isDirty);
  await assert.doesNotReject(() => assertSavedFlowInputs(main));
  assert.ok(await otherDocument.save());
  console.log('PASS: VSIX checks the runScript referenced by the child Flow before replay.');

  const cliDirectory = process.env.MAESTRO_TEST_CLI_DIRECTORY;
  if (cliDirectory) {
    // Exercise characters outside both Western and Simplified Chinese Windows code pages.
    const suite = path.join(workspace, 'suite 目录 🚦');
    const hidden = path.join(suite, '.maestro', 'first.yaml');
    const excluded = path.join(suite, 'excluded.yaml');
    const config = path.join(suite, 'config.yml');
    await fs.mkdir(path.dirname(hidden), { recursive: true });
    await fs.writeFile(hidden, header + '- launchApp\n');
    await fs.writeFile(excluded, header + '- launchApp\n');
    await fs.writeFile(config, "flows: ['.maestro/*.yaml', '*.yaml', '!excluded.yaml']\nexecutionOrder:\n  flowsOrder: [first]\n");
    const check = () => assertSavedFlowInputs(suite, { root: workspace, tools: { cliDirectory, javaPath: '', hdcPath: '' } });
    for (const file of [hidden, excluded, config]) {
      const doc = await vscode.workspace.openTextDocument(file);
      const edit = await vscode.window.showTextDocument(doc);
      assert.ok(await edit.edit(change => change.insert(new vscode.Position(0, 0), '# draft\n')));
      assert.ok(doc.isDirty);
      if (file === excluded) await assert.doesNotReject(check);
      else await assert.rejects(check, error => error instanceof Error &&
        error.message.includes('请先保存') && error.message.includes(path.basename(file)));
      assert.ok(await doc.save());
    }
    await assert.doesNotReject(check);
    console.log('PASS: packaged VSIX and CLI agree on hidden ordered Flows, exclusions and the active suite config.');

    const settings = vscode.workspace.getConfiguration('harmonyosRecorder');
    await settings.update('cliDirectory', cliDirectory, vscode.ConfigurationTarget.Workspace);
    await testOfflineEditor(workspace);

    // Generate with the packaged importer, then exercise the real CLI and extension command below.
    const { importTouchRecording }: typeof import('../src/touch-import') =
      require(path.join(extension.extensionPath, 'dist', 'src', 'touch-import.js'));
    const button = (id: string, text: string, i: number) => ({
      attributes: { id, text, type: 'Button', hierarchy: 'ROOT,' + i, bounds: `[0,${i*40}][80,${(i+1)*40}]` },
    });
    const BUNDLE = 'org.example.app';
    const initial = {attributes:{bundleName:BUNDLE}, children:[button('a.1','打开',0),button('a.1','保存',1),button('b','打开',2)]};
    const next = {attributes:{bundleName:BUNDLE}, children:[button('page.title','详情',0),button('submit','提交',1)]};
    const file = (i: number) => `layout_1787807825593000_${i}.json`;
    const events = [1,2,3].map(i => JSON.stringify({ BUNDLE, OP_TYPE:'click', EVENT_TYPE:'pointer', fingerNumber:1,
      fingerList:[{X_POSI:5, Y_POSI:10, W1_Type:'Button', W1_BOUNDS:'[0,0][80,40]', W1_HIER:'ROOT,0'}],
      FILEPAHT:'/data/local/tmp/' + file(i) })).join('\n');
    const recorded = importTouchRecording(BUNDLE, events, { initial, after:{
      [file(1)]: initial, [file(2)]: initial, [file(3)]: next,
    } }, false, { groupRepeated:true, assertionHints:true });
    assert.equal(recorded.hints,1);
    assert.match(recorded.yaml, /times: 2/);
    assert.match(recorded.yaml, /text: "打开"/);
    for (const [name, source, expected] of [
      ['touch-repeat', recorded.yaml, ''],
      ['touch-assertion', recorded.yaml.replace(/^# (?=- assertVisible:|    id:)/gm,''), ''],
      ['config-only', 'appId: example.fixture', 'Commands Section Required'],
      ['list-only', '- launchApp\n', 'Config Section Required'],
      ['comment-only', '# add a Flow here\n', 'Config Section Required'],
      ['缺少命令 🥇', 'appId: example.fixture', 'Commands Section Required'],
      ['valid', header + '- launchApp\n', ''],
      ['有效用例 📁', header + '- launchApp\n', ''],
    ]) {
      const file = path.join(workspace, name + '.yaml');
      await fs.writeFile(file, source);
      const doc = await vscode.workspace.openTextDocument(file);
      await vscode.window.showTextDocument(doc);
      await vscode.commands.executeCommand('harmonyosRecorder.checkSyntax');
      const diagnostics = vscode.languages.getDiagnostics(doc.uri).filter(d => d.source === 'Maestro');
      assert.equal(diagnostics.length, expected ? 1 : 0, name);
      if (expected) {
        assert.ok(diagnostics[0].message.includes(expected), diagnostics[0].message);
        assert.equal(diagnostics[0].range.start.line, 0);
      }
    }
    const denied = path.join(workspace, 'unsupported-launch.yaml');
    await fs.writeFile(denied, header + '- launchApp:\n    clearKeychain: true\n');
    const blocked = await vscode.workspace.openTextDocument(denied);
    await vscode.window.showTextDocument(blocked);
    await vscode.commands.executeCommand('harmonyosRecorder.checkSyntax');
    const problem = vscode.languages.getDiagnostics(blocked.uri).find(d => d.source === 'Maestro' && d.code === 'UNSUPPORTED_COMMAND');
    assert.ok(problem && problem.severity === vscode.DiagnosticSeverity.Error && problem.message.includes('clearKeychain'));
    assert.ok(problem.relatedInformation?.some(info => info.location.uri.fsPath === blocked.uri.fsPath &&
      info.location.range.start.line === 2 && info.message.includes('钥匙串')));
    console.log('PASS: the original platform diagnostic links to an argument hint on the checked document.');
    console.log('PASS: packaged touch recordings with repeat, combined selectors and an opt-in assertion pass CLI syntax checks.');
    console.log('PASS: the editor marks both missing sections and comment-only files and accepts a complete Flow.');
  }

  const flow = path.join(cases, 'completion.yaml');
  await fs.writeFile(flow, header + '- scrollUntilVisible:\n    element:\n      childOf:\n        traits: sq');
  const completion = await vscode.commands.executeCommand<vscode.CompletionList>(
    'vscode.executeCompletionItemProvider', vscode.Uri.file(flow), new vscode.Position(5, 18));
  assert.ok(completion?.items.some(item => item.label === 'SQUARE' && item.detail === 'Maestro'));
  console.log('PASS: VSIX supplies nested selector enum values from the bundled schema.');
  async function platformSuggestions(filename: string, body: string) {
    const file = path.join(cases, filename);
    await fs.writeFile(file, header + body);
    const doc = await vscode.workspace.openTextDocument(file);
    const result = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', doc.uri, doc.positionAt(doc.getText().length));
    return result.items;
  }
  const permissions = await platformSuggestions('permission-values.yaml',
    '- setPermissions:\n    permissions:\n      ohos.permission.CAMERA: a');
  assert.ok(permissions.some(item => item.label === 'allow' && item.detail?.includes('实验性')));
  const keys = await platformSuggestions('key-values.yaml', '- pressKey: ');
  assert.ok(keys.some(item => item.label === 'Back' && item.detail === 'Maestro'));
  assert.ok(keys.some(item => item.label === 'Lock' && item.detail?.includes('未支持')));
  console.log('PASS: packaged editor uses the HarmonyOS capability catalog for permission values and keys.');

  const hints = path.join(cases, 'command-notes.yaml');
  const contents = header + '- launchApp:\n    permissions:\n      camera: allow\n- tapOn: setPermissions\n- setPer';
  await fs.writeFile(hints, contents);
  const doc = await vscode.workspace.openTextDocument(hints);
  const suggestions = await vscode.commands.executeCommand<vscode.CompletionList>(
    'vscode.executeCompletionItemProvider', doc.uri, doc.positionAt(contents.length));
  assert.ok(suggestions?.items.some(item => item.label === 'setPermissions' && item.detail?.includes('实验性') &&
    typeof item.documentation === 'string' && item.documentation.includes('API 26')));
  const help = async (word: string) => {
    const hover = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider',
      doc.uri, doc.positionAt(contents.indexOf(word) + 1));
    // MarkdownString.appendText escapes literal spaces to non-breaking spaces in the host.
    return (hover ?? []).flatMap(h => h.contents.map(c => typeof c === 'string' ? c : c.value))
      .join('\n').replaceAll('&nbsp;', ' ');
  };
  assert.match(await help('permissions'), /API 26/);
  assert.doesNotMatch(await help('setPermissions'), /API 26/);
  console.log('PASS: VSIX explains HarmonyOS conditions on command names and launch properties, not selector values.');

  // Load the same handler used by the recorder and Testing views from the installed VSIX.
  const { openReplayLink }: typeof import('../src/evidence-editor') =
    require(path.join(extension.extensionPath, 'dist', 'src', 'evidence-editor.js'));
  const source = path.join(cases, 'receipt.yaml');
  const yaml = header + '- assertVisible: 支付成功\n- assertScreenshot: approved/status.png\n';
  await fs.writeFile(source, yaml);
  const snapshot = { label: 'Flow', file: source, offset: yaml.indexOf('- assertScreenshot'),
    sha256: createHash('sha256').update(yaml).digest('hex') };
  await openReplayLink(snapshot);
  const receipt = vscode.window.activeTextEditor!;
  assert.equal(path.relative(source, receipt.document.fileName), '');
  assert.equal(receipt.selection.start.line, 3);
  assert.match(receipt.document.getText(receipt.selection), /assertScreenshot/);
  await receipt.edit(builder => builder.insert(new vscode.Position(0, 0), '# local edit\n'));
  await assert.rejects(openReplayLink(snapshot), /YAML 快照已改变/);
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  const comparison = { label: '实测图', file: baseline, screenshotPhase: 'failure' as const,
    comparison: { stem: 'receipt', role: 'actual' as const } };
  await assert.rejects(openReplayLink(comparison), /缺少图像摘要/);
  await assert.rejects(openReplayLink({ ...comparison, sha256: 'f'.repeat(64) }), /产物已改变/);
  console.log('PASS: VSIX opens the exact visual assertion and refuses edited YAML or unverified comparison images.');
}
