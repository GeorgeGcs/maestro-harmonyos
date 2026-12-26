import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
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
  assert.equal(problems(selected)[0].range.start.line, 2, 'Recover a missing offline position from check-syntax');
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
  await testImpactEditor(workspace, header);
  await testGitImpact(workspace, header);
  await testBatchEditor(folder, header, problems);
  await testCalibrationEditor(workspace, folder, extension.extensionUri);

}

async function testCalibrationEditor(workspace: string, folder: string, extension: vscode.Uri) {
  const packaged = (name: string) => require(path.join(extension.fsPath, 'dist', 'src', name + '.js'));
  const { inspectCalibration }: typeof import('../src/launcher') = packaged('launcher');
  const { calibrationQuery }: typeof import('../src/visual-calibration') = packaged('visual-calibration');
  const { showCalibration }: typeof import('../src/calibration-view') = packaged('calibration-view');
  const { PNG } = require('pngjs');
  const settings = { cliDirectory: process.env.MAESTRO_TEST_CLI_DIRECTORY!, javaPath: '', hdcPath: path.join(folder, 'no-hdc') };
  const files = ['基准.png', '正常 & 稳定.png', '切换.png', '不同尺寸.png'].map(name => path.join(folder, name));
  for (const [i, file] of files.entries()) {
    const image = new PNG({ width: 10, height: i === 3 ? 11 : 10 });
    image.data.fill(255);
    image.data.fill(0, 0, i * 5 * 4);
    await fs.writeFile(file, PNG.sync.write(image));
  }
  const query = calibrationQuery(workspace, files[0], [files[1]], [files[2]], 95);
  const data = await inspectCalibration(workspace, settings, query);
  assert.ok(data.currentSeparates);
  assert.deepEqual(data.range, { lowerExclusive: 90, upperInclusive: 95 });
  assert.deepEqual(data.samples.map(s => s.differentPixels), [5, 10]);
  const panel = showCalibration(extension, data);
  try {
    assert.match(panel.webview.html, /正常 &amp; 稳定.png/);
    assert.match(panel.webview.html, /90% &lt; 阈值 ≤ 95%/);
    assert.equal(panel.webview.html.split('data:image/png;base64,').length, 3);
    for (const name of ['calibration.css', 'calibration.js']) await fs.access(path.join(extension.fsPath, 'media', name));
    assert.ok((await vscode.commands.getCommands(true)).includes('harmonyosRecorder.calibrate'));
  } finally { panel.dispose(); }
  await assert.rejects(inspectCalibration(workspace, settings,
    calibrationQuery(workspace, files[0], [files[1]], [files[3]], 95)), /不同尺寸.png.*10x11.*10x10/);
  console.log('PASS: offline calibration uses the packaged CLI, reports both masks and rejects size mismatch.');
}

async function testImpactEditor(workspace: string, header: string) {
  const folder = await fs.mkdtemp(path.join(workspace, 'impact-'));
  const child = vscode.Uri.file(path.join(folder, '子流程.yaml'));
  const suites = ['普通 1', '录屏 2'].map(dir => vscode.Uri.file(path.join(folder, dir)));
  await fs.writeFile(child.fsPath, header + '- back\n');
  for (const suite of suites) {
    await fs.mkdir(suite.fsPath);
    await fs.writeFile(path.join(suite.fsPath, 'same.yaml'), header + '- runFlow: ../子流程.yaml\n');
  }
  const listed = await vscode.commands.executeCommand<import('../src/flow-impact').ImpactReport>('harmonyosRecorder.loadSuites', suites);
  assert.equal(listed?.suites.length, 2, 'The packaged extension must accept a multi-directory selection');
  const api = vscode.extensions.getExtension('HarmonyPandaWorkshop.maestro-harmonyos-recorder')!.exports;
  assert.deepEqual(api.getFlowCounts(), { suites: 2, entries: 2 });
  // A run can write a YAML copy below artifacts/ while the suite is the workspace root.
  // It is neither a default top-level entry nor one of the files read by the planner.
  const copy = vscode.Uri.joinPath(suites[0], 'artifacts', 'recorder', 'replay-test', 'sources', 'copy.yaml');
  await fs.mkdir(path.dirname(copy.fsPath), { recursive: true });
  await fs.writeFile(copy.fsPath, header + '- back\n');
  const nested = await vscode.window.showTextDocument(copy);
  assert.ok(await nested.edit(edit => edit.insert(new vscode.Position(0, 0), '# archived copy\n')));
  assert.ok(await nested.document.save());
  assert.deepEqual(api.getFlowCounts(), { suites: 2, entries: 2 }, 'an unrelated archived YAML copy invalidated the suite');
  const get = () => vscode.commands.executeCommand<import('../src/flow-impact').ImpactReport>('harmonyosRecorder.impact', [child]);
  const report = await get();
  assert.deepEqual(report.suites.map(s => s.entries[0].affected), [true, true]);
  const ref = report.suites[1].entries[0].paths[0][0];
  await vscode.commands.executeCommand('harmonyosRecorder.openReference', ref.from, ref.line);
  assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath, path.join(suites[1].fsPath, 'same.yaml'));
  assert.equal(vscode.window.activeTextEditor?.selection.active.line, 2);
  await vscode.commands.executeCommand('harmonyosRecorder.checkImpact');
  const editor = await vscode.window.showTextDocument(child);
  assert.ok(await editor.edit(builder => builder.insert(new vscode.Position(0, 0), '# unsaved\n')));
  assert.deepEqual(api.getFlowCounts(), { suites: 0, entries: 0 }, 'stale suites must be removed from Testing');
  assert.equal(await get(), undefined, 'Unsaved dependencies must not produce a current impact result');
  assert.ok(await editor.document.save());
  const fresh = await get();
  assert.equal(fresh.suites.length, 2);
  assert.deepEqual(api.getFlowCounts(), { suites: 2, entries: 2 });
  const newEntry = vscode.Uri.joinPath(suites[0], 'additional.yaml');
  await fs.writeFile(newEntry.fsPath, header + '- back\n');
  const additional = await vscode.window.showTextDocument(newEntry);
  assert.ok(await additional.edit(edit => edit.insert(new vscode.Position(0, 0), '# new top-level entry\n')));
  assert.deepEqual(api.getFlowCounts(), { suites: 0, entries: 0 }, 'a new top-level Flow must invalidate both lists');
  assert.ok(await additional.document.save());
  console.log('PASS: archived YAML does not clear the testing view and a new top-level entry does.');
  console.log('PASS: native Testing entries update on reload and disappear on a dirty child.');
  console.log('PASS: packaged impact preview distinguishes same names, jumps to the reference and rejects unsaved input.');
}

async function testGitImpact(workspace: string, header: string) {
  // runExtension creates this fresh directory. Never initialise an arbitrary developer's workspace.
  assert.equal(path.basename(workspace), 'workspace');
  assert.match(path.basename(path.dirname(workspace)), /^extension-host-/);
  await fs.mkdir(path.join(workspace, '.git'));
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('GIT_')) delete env[name];
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = path.join(workspace, '.git', 'empty-global');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=unused-hooks', ...args], { cwd: workspace, env, windowsHide: true });
  git('init', '-q', '--template=');
  const root = path.join(workspace, 'git-sample');
  const suite = vscode.Uri.file(path.join(root, 'entries'));
  const child = vscode.Uri.file(path.join(root, '共享步骤.yaml'));
  await fs.mkdir(suite.fsPath, { recursive: true });
  await fs.writeFile(path.join(workspace, '.gitignore'), '/*\n!/git-sample/\n', { flag: 'wx' });
  await fs.writeFile(child.fsPath, header + '- back\n');
  await fs.writeFile(path.join(suite.fsPath, 'a.yaml'), header + '- runFlow: ../共享步骤.yaml\n');
  await fs.writeFile(path.join(suite.fsPath, 'b.yaml'), header + '- launchApp\n');
  git('add', '--force', '--', '.gitignore', 'git-sample');
  git('commit', '-qm', 'Git selection fixture');
  const read = () => vscode.commands.executeCommand<import('../src/flow-impact').ImpactReport>(
    'harmonyosRecorder.impactFromGit', [suite], undefined, 'HEAD');
  const empty = await read();
  assert.ok(empty?.git && empty.git.head === empty.git.base);
  assert.deepEqual(empty.changed, []);
  const extension = vscode.extensions.getExtension('HarmonyPandaWorkshop.maestro-harmonyos-recorder')!;
  const { recommendedRun }: typeof import('../src/flow-impact') = require(path.join(extension.extensionPath, 'dist', 'src', 'flow-impact.js'));
  assert.equal(recommendedRun(empty).selected.length, 0);
  await vscode.commands.executeCommand('harmonyosRecorder.runRecommended');
  await fs.appendFile(child.fsPath, '# update\n');
  const saved = await read();
  assert.deepEqual(saved.changed, ['git-sample/共享步骤.yaml']);
  assert.deepEqual(recommendedRun(saved).selected.map(f => f.file), ['git-sample/entries/a.yaml']);
  await vscode.commands.executeCommand('harmonyosRecorder.checkImpact');
  const editor = await vscode.window.showTextDocument(child);
  assert.ok(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '# unsaved\n')));
  assert.deepEqual(extension.exports.getFlowCounts(), { suites: 0, entries: 0 });
  assert.equal(await read(), undefined, 'Git selection after an unsaved edit must be rejected');
  assert.ok(await editor.document.save());
  assert.equal(await vscode.commands.executeCommand('harmonyosRecorder.impactFromGit', [suite], undefined, 'unknown-base'), undefined);
  assert.deepEqual(extension.exports.getFlowCounts(), { suites: 0, entries: 0 });
  console.log('PASS: packaged Git selection skips a clean tree, narrows a changed child and rejects dirty or missing input.');
}

async function testBatchEditor(folder: string, header: string, problems: (uri: vscode.Uri) => vscode.Diagnostic[]) {
  const batch = 'harmonyosRecorder.checkSelected';
  const [a, b, c, child] = ['first.yaml', '第二 份.yaml', 'valid.yml', 'shared flow.yml']
    .map(file => vscode.Uri.file(path.join(folder, file)));
  const source = header + '- tapOn:\n    txet: 登录 # keep\n';
  for (const parent of [a, b]) await fs.writeFile(parent.fsPath, header + '- runFlow: shared flow.yml\n');
  await fs.writeFile(c.fsPath, header + '- back\n');
  await fs.writeFile(child.fsPath, source);
  const parent = await vscode.workspace.openTextDocument(a);
  const definitions = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(
    'vscode.executeDefinitionProvider', a, parent.positionAt(parent.getText().indexOf('shared flow.yml') + 2));
  assert.ok(definitions.some(item => ('targetUri' in item ? item.targetUri : item.uri).fsPath === child.fsPath));
  console.log('PASS: Go to Definition resolves the referenced Flow in the packaged extension.');
  const doc = await vscode.workspace.openTextDocument(child);
  await vscode.window.showTextDocument(doc, { preview: false });
  await vscode.commands.executeCommand(batch, a, [a, b, c, a]);
  for (const parent of [a, b, c]) assert.deepEqual(problems(parent), []);
  const owners = () => problems(child)[0]?.relatedInformation?.map(link => link.location.uri.fsPath).sort();
  assert.deepEqual(problems(child).map(d => [d.code, d.range.start.line, d.range.start.character]), [['unknown-property', 3, 4]]);
  assert.deepEqual(owners(), [a.fsPath, b.fsPath].sort());
  await vscode.commands.executeCommand('harmonyosRecorder.checkSyntax', a);
  assert.equal(problems(child).length, 1, 'offline and batch checks should report the same finding only once');
  assert.deepEqual(owners(), [a.fsPath, b.fsPath].sort());
  const edit = new vscode.WorkspaceEdit();
  await vscode.workspace.openTextDocument(b);
  edit.insert(b, new vscode.Position(0, 0), '# edited\n');
  assert.ok(await vscode.workspace.applyEdit(edit));
  assert.deepEqual(owners(), [a.fsPath], 'editing B must retain the diagnostic from A');
  const fixes = await vscode.commands.executeCommand<vscode.CodeAction[]>(
    'vscode.executeCodeActionProvider', child, problems(child)[0].range, vscode.CodeActionKind.QuickFix.value);
  const fix = fixes.find(item => item.title === '将 txet 改为 text');
  assert.ok(fix?.edit, 'No unambiguous fix was offered for the child selector');
  assert.equal(doc.getText(), source);
  assert.ok(await vscode.workspace.applyEdit(fix.edit));
  assert.equal(doc.getText(), source.replace('txet', 'text'));
  assert.ok(doc.isDirty);
  assert.deepEqual(problems(child), []);
  await vscode.commands.executeCommand(batch, [a, c]);
  assert.deepEqual(problems(child), [], 'dirty child must not be checked from stale disk content');
  assert.ok(await doc.save());
  assert.ok(await (await vscode.workspace.openTextDocument(b)).save());
  await vscode.commands.executeCommand(batch, [a, b, c]);
  for (const uri of [a, b, c, child]) assert.deepEqual(problems(uri), []);
  console.log('PASS: batch diagnostics retain both entry points, survive one edit and clear after a verified quick fix.');
}
