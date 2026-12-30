import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';

// Explicit opt-in only. The ordinary VSIX and CI tests never launch an app.
export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension('HarmonyPandaWorkshop.maestro-harmonyos-recorder')!;
  assert.equal(path.relative(extension.extensionPath, process.env.MAESTRO_TEST_PACKAGED_EXTENSION!), '');
  const deviceId = process.env.MAESTRO_TEST_DEBUG_DEVICE;
  const cli = process.env.MAESTRO_TEST_CLI_DIRECTORY;
  assert.ok(deviceId && cli, 'Select a dedicated device with ComponentCollection and the matching CLI.');
  await extension.activate();
  const folder = vscode.workspace.workspaceFolders![0];
  const root = folder.uri.fsPath, file = path.join(root, 'debug.yaml'), child = path.join(root, 'child.yaml');
  const settings = vscode.workspace.getConfiguration('harmonyosRecorder');
  await settings.update('cliDirectory', cli, vscode.ConfigurationTarget.Workspace);
  await settings.update('abilityName', 'MainAbility', vscode.ConfigurationTarget.Workspace);
  await settings.update('debugVariables', ['CITY', 'PASSWORD', 'output.count'], vscode.ConfigurationTarget.Global);
  const header = 'appId: ohos.samples.componentcollection\n';
  await fs.writeFile(file, header + [
    'env:', '  CITY: Hangzhou', '  PASSWORD: dummy', '---', '- launchApp',
    '- evalScript: ${output.count = 1}', '- runFlow: child.yaml', '- assertVisible: 弹窗',
    '- takeScreenshot: debug-finished', '',
  ].join('\n'));
  await fs.writeFile(child, header + [
    '---', '- assertVisible:', '    id: tabBar3', '- tapOn:', '    id: tabBar3', '    retryTapIfNoChange: false', '',
  ].join('\n'));
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
  const type = 'maestro-harmonyos';
  const bp = new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(child), new vscode.Position(4, 0)));
  vscode.debug.addBreakpoints([bp]);
  const events: { session: vscode.DebugSession; event: string; body: Record<string, unknown> }[] = [];
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory(type, {
    createDebugAdapterTracker: session => ({
      onDidSendMessage(message) {
        if (message.type !== 'event') return;
        if (message.event === 'output') console.log(message.body.output.trim());
        events.push({ session, event: message.event, body: message.body });
      },
    }),
  });
  let cursor = 0;
  async function event(name: string) {
    const until = Date.now() + 240_000;
    while (Date.now() < until) {
      while (cursor < events.length) {
        const e = events[cursor++];
        if (e.event === name) return e;
        assert.notEqual(e.event, 'terminated', 'Debug session ended before ' + name);
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Timed out waiting for ' + name);
  }
  async function at(name: string, line: number, reason: string) {
    const { session, body } = await event('stopped');
    const { stackFrames } = await session.customRequest('stackTrace', { threadId: 1 });
    console.log('Paused', body.reason, stackFrames.map((f: {source: {name: string}; line: number}) => f.source.name + ':' + f.line));
    assert.equal(body.reason, reason);
    assert.equal(stackFrames[0].source.name, name);
    assert.equal(stackFrames[0].line, line);
    if (name === 'child.yaml') assert.equal(stackFrames[1].line, 8);
    return session;
  }
  async function start() {
    assert.ok(await vscode.debug.startDebugging(folder, { type, name: 'ComponentCollection debug',
      request: 'launch', flow: file, stopOnEntry: true, deviceId }));
    return at('debug.yaml', 6, 'entry');
  }
  try {
    const session = await start();
    const command = (name: string) => session.customRequest(name, { threadId: 1 });
    await command('continue');
    await command('pause');
    await at('debug.yaml', 7, 'pause');
    await command('next');
    await at('debug.yaml', 8, 'step');
    const { scopes } = await session.customRequest('scopes', { frameId: 1 });
    const { variables } = await session.customRequest('variables', { variablesReference: scopes[1].variablesReference });
    assert.deepEqual(variables.map((v: {value: string}) => v.value), ['Hangzhou', '[redacted]', '1']);
    await command('stepIn');
    await at('child.yaml', 3, 'step');
    await command('continue');
    await at('child.yaml', 5, 'breakpoint');
    await command('stepOut');
    await at('debug.yaml', 9, 'step');
    await command('continue');
    assert.equal((await event('exited')).body.exitCode, 0);
    await event('terminated');
    console.log('PASS: VSIX debug entry, pause, step, child breakpoint, variables, continue and release.');
    const again = await start();
    await again.customRequest('terminate');
    await event('terminated');
    const runs = path.join(root, 'artifacts', 'recorder');
    const states: string[] = [];
    for (const dir of await fs.readdir(runs)) {
      const agent = path.join(runs, dir, 'agent'), runRoot = path.join(agent, 'runs');
      const run = path.join(runRoot, (await fs.readdir(runRoot, { withFileTypes: true })).find(entry => entry.isDirectory())!.name);
      const attempt = (await fs.readdir(run, { withFileTypes: true })).find(entry => entry.isDirectory())!.name;
      const result = JSON.parse(await fs.readFile(path.join(run, attempt, 'result.json'), 'utf8')).data;
      assert.equal(result.cleanup.state, 'complete');
      assert.equal((await fs.stat(path.join(agent, attempt + '.released'))).size, 0);
      states.push(result.status);
    }
    assert.deepEqual(states.sort(), ['cancelled', 'passed']);
    console.log('PASS: second session stopped on entry, both attempts released.');
  } finally {
    vscode.debug.removeBreakpoints([bp]);
    tracker.dispose();
    if (vscode.debug.activeDebugSession?.type === type) {
      await vscode.debug.stopDebugging(vscode.debug.activeDebugSession);
      const until = Date.now() + 60_000;
      while (extension.exports.getStatus().busy && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
}
