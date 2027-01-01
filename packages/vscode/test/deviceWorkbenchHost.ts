import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { editor as Editor } from '../src/recorder-panel';
import type { workbenchPage } from '../src/workbench-page';

// Only this opt-in extension test installs the DOM driver. Drive the packaged scripts rather than a fake model.
const driver = String.raw`
const create = window.createWorkbench;
window.createWorkbench = send => {
  let sends = 0;
  const app = create((...request) => { ++sends; return send(...request); });
  const $ = selector => document.querySelector(selector);
  const text = selector => $(selector)?.textContent || '';
  let phase = 'open';
  async function wait(name, predicate) {
    phase = name;
    const deadline = Date.now() + (name === 'device frame' ? 20000 : 100000);
    while (Date.now() < deadline) {
      if (!$('#notice').hidden) throw Error(text('#noticeText'));
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    throw Error(phase + ' timed out · ' + text('#phase') + ' · '+text('#status')+' · '+text('#runStatus'));
  }
  function click(selector) {
    const button = $(selector);
    if (!button || button.disabled) throw Error('Unavailable button ' + selector);
    button.click();
  }
  const mark = name => send('testProgress', { name });
  const mode = () => $('#mh-workbench').dataset.mode;
  const sourceAt = (file,line) => text('#sourceTabs [aria-pressed=true]') === file &&
    text('#sourceCode .is-current .mh-ln') === String(line);
  async function tap(id) {
    const control = '#nodes button[title^="ID: '+id+'\\a"]';
    await wait('find ' + id, () => {
      if ($('#refresh').disabled || !$('#nodes button')) return false;
      if (!$(control)) throw Error('Open the ComponentCollection home page before testing. Missing tab ' + id);
      return true;
    });
    $('#tree').open = true;
    click(control);
    await wait('preview '+id,() => !$('#tap').disabled && text('#selectorCandidates').includes(id));
    if (id === 'tabBar3' && !$('#watchSelector').hidden) {
      const before = text('#stepCount');
      click('#watchSelector');
      await wait('pin selector', () => !$('#stopWatch').disabled && !$('#selectorHealth').hidden &&
        text('#healthCount').includes('1 → 1') && !$('#tap').disabled);
      if (before !== text('#stepCount')) throw Error('Pinning a selector recorded a step');
      mark('pinned a unique selector without adding YAML');
    }
    click('#tap');
  }
  async function scopedOrders() {
    const recorded = n => wait('order step ' + n, () => !$('#refresh').disabled && text('#stepCount') === n + ' 步');
    const selectOrder = async letter => {
      const items = [...document.querySelectorAll('#nodes button')].filter(n => n.title.startsWith('ID: order.open\n'));
      if (items.length !== 2) throw Error('Expected two order buttons in Command Lab.');
      $('#tree').open = true;
      items[1].click();
      await wait('container '+letter, () => !$('#tap').disabled &&
        text('#selectorCandidates').includes('orderCard' + letter) && text('#selectorCandidates').includes('childOf:'));
    };
    await wait('connected', () => !$('#launch').disabled);
    click('#launch');
    await recorded(1);
    await selectOrder('B');
    click('#watchSelector');
    await wait('tracking B', () => !$('#stopWatch').disabled && !$('#tap').disabled);
    click('#tap');
    await recorded(2);
    if (!text('#nodes').includes('当前订单 B')) throw Error('Not B');
    await tap('demo.order');
    await recorded(3);
    if (!text('#healthDetail').includes('位置已变')) throw Error('Order movement not reported');
    await selectOrder('A');
    click('#tap');
    await recorded(4);
    if (!text('#nodes').includes('当前订单 A')) throw Error('Not A after reordering');
    $('#assertText').value = '当前订单 A';
    click('#assertTextAction');
    await recorded(5);
    click('#save');
    await new Promise(resolve => setTimeout(resolve,1100));
    if ($('#stepTrace').checked) throw Error('Step trace must be opt-in');
    click('#stepTrace');
    click('#replay');
    await wait('order replay', () => mode() === 'report' && text('#runStatus').includes('通过') && text('#runStatus').includes('已释放'));
    async function inspectReorder() {
      const taps = [...document.querySelectorAll('#reportSteps .mh-step')].filter(n => n.textContent.includes('点击控件'));
      if (taps.length !== 3) throw Error('Expected the three recorded taps');
      taps[1].click();
      const order = () => [...document.querySelectorAll('#layoutRows button')].find(n => n.textContent.includes('orderCardB / order.open'));
      await wait('paired trace', () => text('#reportCount') === '3 / 5' && text('#layoutPhase') === '操作后控件树' &&
        $('#stepFrame').naturalWidth && order());
      const requests = sends;
      order().click();
      const after = text('#layoutNote');
      click('#photoOptions button');
      if (text('#layoutPhase') !== '操作前控件树' || !text('#layoutNote').includes('orderCardB / order.open') ||
          text('#layoutNote') === after || $('#traceBound').hidden || sends !== requests) throw Error('Mismatched before/after mapping');
    }
    await inspectReorder();
    click('#listTraces');
    await wait('archive names', () => !$('#archiveBar').hidden && !$('#openTrace').disabled);
    click('#openTrace');
    await wait('read only archive', () => $('#mh-workbench').dataset.archive === 'true');
    await inspectReorder();
    if (!$('#debugFailure').hidden || $('#rerun').getClientRects().length) throw Error('Archive exposes device actions');
    click('#closeTrace');
    await wait('return to active report', () => $('#mh-workbench').dataset.archive === 'false');
    mark('paired trace and read-only archive, no replay');
    mark('done');
  }
  async function run() {
    await wait('ready', () => !$('#connect').disabled);
    click('#connect');
    if (window.testScopedOrders) return scopedOrders();
    // Bringing a running ComponentCollection to the front can preserve tab 3.
    // A second tap on the active tab correctly offers no navigation assertion.
    await wait('initial tabs', () => !$('#refresh').disabled && !!$('#nodes button'));
    mark(text('#nodes').includes('BindContextMenu') ? 'warm start on global methods' : 'other initial tab');
    await tap('tabBar0');
    await wait('components selected', () => text('#stepCount') === '1 步' && !$('#undo').disabled);
    if (text('#nodes').includes('BindContextMenu')) throw Error('Did not reach the components tab');
    click('#undo');
    await wait('draft reset', () => text('#stepCount') === '0 步' && !$('#refresh').disabled);
    await tap('tabBar3');
    await wait('suggestion',() => !$('#acceptHint').disabled && text('#hintYaml').includes('弹窗'));
    if ($('#highlight').hidden || !text('#targetLabel')) throw Error('missing assertion target');
    click('#acceptHint');
    await wait('assertion',() => text('#stepCount') === '2 步' && !$('#refresh').disabled);
    if (!$('#watchSelector').hidden) {
      if ($('#selectorHealth').hidden || !text('#healthCount').includes('1 → 1')) throw Error('Watch lost after a new snapshot');
      click('#stopWatch');
      await wait('unpin selector', () => $('#selectorHealth').hidden && !$('#refresh').disabled);
      if (text('#stepCount') !== '2 步') throw Error('Unpinning recorded a step');
      mark('selector still unique after navigating, then unpinned');
    }
    await tap('tabBar0');
    await wait('ready to save',() => text('#stepCount') === '3 步' && !$('#save').disabled);
    if (!$('#dismissHint').disabled) click('#dismissHint');
    if (!$('#yaml').value.includes('assertVisible')) throw Error('Missing assertion');
    click('#save');
    await new Promise(resolve => setTimeout(resolve,1100));
    mark('selector, suggestion and three steps');
    click('#replay');
    await wait('replay', () => mode() === 'report' && text('#runStatus').includes('通过') && text('#runStatus').includes('已释放'));
    mark('replay and release');
    click('nav [data-mode=debug]'); click('#debugFile');
    await wait('failure entry', () => sourceAt('expected-miss.yaml',4));
    click('#resume');
    await wait('failure evidence', () => mode() === 'report' && text('#phase') === '失败' &&
      text('#sourceLine') === '第 8 行' && text('#cleanup').includes('已释放') && $('#stepFrame').naturalWidth > 0);
    if (!text('#reportCode').includes('extendedWaitUntil')) throw Error('Wrong failing command');
    if (!text('#evidenceHeading').includes('第 4 步') || text('#reportCount') !== '4 / 4') throw Error('Report numbering differs');
    if (!text('#stepDetails').includes('extendedWaitUntil')) throw Error('Expected the YAML command name');
    mark('failed line 8, screenshot and release');
    if ($('#reviewFailure').hidden) throw Error('Failure scene missing');
    const before = sends;
    click('#reviewFailure');
    await wait('read-only frames', () => !$('#failureScene').hidden &&
      Array.from(document.querySelectorAll('#sceneFrames img')).length === 2 && Array.from(document.querySelectorAll('#sceneFrames img')).every(image => image.naturalWidth > 0));
    if (!text('#sceneSummary').includes('第 8 行') || !text('#sceneFrames').includes('匹配 0 项') ||
        !text('#sceneFacts').includes('条件未满足') || !text('#sceneFacts').includes('YAML 设置 1800 ms') ||
        !text('#sceneFacts').includes('失败信息') || !$('#debugFailure').hidden) throw Error('Incorrect failure scene');
    click('#closeScene');
    if (!$('#failureScene').hidden || $('#reportSteps').hidden || sends !== before || !text('#cleanup').includes('已释放')) {
      throw Error('Read-only inspection changed the run or contacted the host');
    }
    mark('read-only failure, two verified images and wait, no host request');
    if ($('#debugFailure').hidden || $('#failureEntry').hidden) throw Error('Cannot debug this failure: ' + text('#failureBlocked'));
    click('#debugFailure');
    if ($('#failureConfirm').hidden || !text('#failurePrompt').includes('第 8 行')) throw Error('Missing restart confirmation');
    click('#cancelFailure');
    if (!$('#failureConfirm').hidden || mode() !== 'report') throw Error('Cancel should stay in the report');
    click('#debugFailure'); click('#confirmFailure');
    await wait('stop before failed assertion', () => sourceAt('expected-miss.yaml',8) && text('#phase') === '断点暂停');
    click('#stop');
    await wait('release after failure debug', () => mode() === 'report' && text('#runStatus').includes('已停止') &&
      text('#runStatus').includes('已释放'));
    mark('stopped before failed assertion, released');
    click('nav [data-mode=debug]'); click('#debugFile');
    await wait('debug entry', () => sourceAt('debug.yaml',6));
    click('#next');
    await wait('step to assignment', () => sourceAt('debug.yaml',7));
    click('#next');
    await wait('variables', () => sourceAt('debug.yaml',8) && text('#variables').includes('Hangzhou'));
    if (text('#sourceCode').includes('dummy') || text('#variables').includes('dummy') ||
        !text('#variables').includes('••••••')) throw Error('Watch or source not masked');
    click('#stepIn');
    await wait('child', () => sourceAt('child.yaml',3) && text('#stack').includes('debug.yaml'));
    click('#sourceCode [aria-label="设置第 5 行断点"]');
    await wait('breakpoint armed', () => !!$('#sourceCode [aria-label="移除第 5 行断点"]'));
    click('#resume');
    await wait('child breakpoint',() => sourceAt('child.yaml',5) && text('#phase') === '断点暂停');
    mark('child breakpoint');
    await wait('device frame', () => $('#runFrame').naturalWidth > 0);
    click('#stack button:last-child');
    await wait('parent view',() => sourceAt('debug.yaml',8));
    click('#stack button:first-child');
    await wait('child again', () => sourceAt('child.yaml',5));
    click('#stepOut');
    await wait('step out', () => sourceAt('debug.yaml',9));
    click('#resume');
    await wait('debug end', () => mode() === 'report' && text('#runStatus').includes('通过') && text('#runStatus').includes('已释放'));
    mark('preview, step, watches, child breakpoint, stack, step out, release');
    click('nav [data-mode=debug]'); click('#debugFile');
    await wait('cancel entry', () => sourceAt('debug.yaml',6));
    click('#stop');
    await wait('cancel', () => text('#runStatus').includes('已停止') && text('#runStatus').includes('已释放'));
    mark('done');
  }
  setTimeout(() => run().catch(e => send('testFailure', { phase, error:e.message })), 400);
  return app;
};`;

export async function run(): Promise<void> {
  const device = process.env.MAESTRO_TEST_DEBUG_DEVICE, cli = process.env.MAESTRO_TEST_CLI_DIRECTORY;
  const ext = vscode.extensions.getExtension('HarmonyPandaWorkshop.maestro-harmonyos-recorder')!;
  assert.ok(device && cli, 'This test requires an explicit, dedicated device and CLI.');
  assert.equal(path.relative(ext.extensionPath, process.env.MAESTRO_TEST_PACKAGED_EXTENSION!), '');
  const folder = vscode.workspace.workspaceFolders![0];
  const root = folder.uri.fsPath;
  const config = vscode.workspace.getConfiguration('harmonyosRecorder', folder.uri);
  await config.update('cliDirectory', cli, vscode.ConfigurationTarget.Workspace);
  const scoped = process.env.MAESTRO_TEST_SCOPED_SELECTORS === '1';
  const abilityName = scoped ? 'EntryAbility' : 'MainAbility';
  await config.update('abilityName', abilityName, vscode.ConfigurationTarget.Workspace);
  await config.update('debugVariables', ['CITY', 'PASSWORD', 'output.count'], vscode.ConfigurationTarget.Global);
  const appId = scoped ? 'org.harmonypanda.maestro.commandlab' : 'ohos.samples.componentcollection';
  const header = 'appId: ' + appId + '\n';
  await fs.writeFile(path.join(root, 'expected-miss.yaml'), header +
    'name: expected-miss\n---\n- launchApp\n- assertVisible:\n    id: tabBar3\n- takeScreenshot: before-check\n' +
    '- extendedWaitUntil:\n    visible: 弹窗\n    timeout: 1800\n');
  await fs.writeFile(path.join(root, 'debug.yaml'), header + [
    'env:', '  CITY: Hangzhou', '  PASSWORD: dummy', '---', '- launchApp',
    '- evalScript: ${output.count = 1}', '- runFlow: child.yaml', '- assertVisible: 弹窗', '- takeScreenshot: debug-finished','',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'child.yaml'), header +
    '---\n- assertVisible:\n    id: tabBar3\n- tapOn:\n    id: tabBar3\n    retryTapIfNoChange: false\n');
  await ext.activate();
  const packaged = (name: string) => {
    // VS Code can normalize the drive letter differently from Node. Always use the active copy.
    const key = path.join(ext.extensionPath, 'dist', 'src', name + '.js');
    const module = Object.values(require.cache).find(entry => entry && path.relative(key, entry.filename) === '');
    assert.ok(module, 'Expected the loaded VSIX module ' + name);
    return module.exports;
  };
  const ui: typeof Editor = packaged('recorder-panel').editor;
  const page: { workbenchPage: typeof workbenchPage } = packaged('workbench-page');
  const original = { ...ui }, originalPage = page.workbenchPage;
  if (process.env.MAESTRO_TEST_EXPECT_BUSY === '1') {
    let observed: string | undefined, reachedApp = false;
    try {
      ui.pickDevice = async devices => {
        const match = devices.find(d => d.label === device);
        observed = match?.status;
        return observed === 'busy' ? match : undefined;
      };
      ui.app = async () => { reachedApp = true; return undefined; };
      await vscode.commands.executeCommand('harmonyosRecorder.connect');
      assert.equal(observed,'busy');
      assert.equal(reachedApp,false);
      assert.equal(ext.exports.getStatus().connected,false);
      console.log('PASS: another owner was busy. The packaged editor refused to attach.');
    } finally { Object.assign(ui, original); }
    return;
  }
  let success!: () => void, failure!: (error: unknown) => void;
  const done = new Promise<void>((resolve, reject) => {success = resolve; failure = reject;});
  const timer = setTimeout(() => failure(new Error('Webview did not complete.')), 600000);
  const ready = setTimeout(() => failure(new Error('Webview not ready.')), 45000);
  let debugFiles = 0;
  try {
    // Respond to native dialogs only. All clicks, device discovery, recording, replay and debug traffic stay real.
    ui.pickDevice = async devices => {
      const selected = devices.find(d => d.label === device);
      assert.ok(selected, 'The named device must be available.');
      return selected;
    };
    ui.app = async () => ({ appId, abilityName, moduleName:undefined });
    ui.save = async dest => vscode.Uri.file(dest);
    ui.debugFile = async () => vscode.Uri.file(path.join(root, debugFiles++ ? 'debug.yaml' : 'expected-miss.yaml'));
    page.workbenchPage = (host, nonce, asset, style) => {
      console.log('Workbench HTML rendered by packaged extension.');
      const html = originalPage(host, nonce, asset, style);
      const i = html.lastIndexOf('<script ');
      assert.ok(i > 0);
      return html.slice(0,i) + '<script nonce="' + nonce + '">' + (scoped ? 'window.testScopedOrders=true;' : '') + driver + '</script>' + html.slice(i);
    };
    ui.create = (context, beside, receive) => {
      console.log('Workbench panel opened.');
      const view = original.create(context, beside, (data: any) => {
        if (data.type === 'testProgress') {
          console.log('Webview:',data.name);
          if (data.name === 'done') success();
        } else if (data.type === 'testFailure') failure(new Error(data.phase + ': ' + data.error));
        else {
          if (data.type === 'ready') clearTimeout(ready);
          console.log('Workbench action:', data.type);
          receive(data);
        }
      });
      view.onDidChangeViewState(() => console.log('Panel visibility:',view.visible));
      assert.ok(view.webview.html.includes('window.createWorkbench = send'));
      return view;
    };
    await vscode.commands.executeCommand('harmonyosRecorder.open');
    console.log('Host status', ext.exports.getStatus());
    await done;
    const yaml = await fs.readFile(path.join(root, 'recorded-flow.yaml'), 'utf8');
    if (scoped) {
      assert.match(yaml,/orderCardB[\s\S]*orderCardA[\s\S]*当前订单 A/);
      assert.equal(yaml.match(/childOf:/g)?.length, 2);
      assert.equal(yaml.match(/^- /gm)?.length, 5);
      assert.doesNotMatch(yaml,/point:/);
      const runs = await fs.readdir(path.join(root, 'artifacts', 'recorder'));
      assert.equal(runs.filter(name => name.startsWith('replay-')).length, 1);
      console.log('PASS: packaged recorder chose unique containers after a reorder, replayed five steps, released and inspected both traces without a second run.');
      return;
    }
    assert.match(yaml,/tabBar3[\s\S]*assertVisible[\s\S]*弹窗[\s\S]*tabBar0/);
    assert.equal(yaml.match(/^- /gm)?.length, 3);
    const runs = path.join(root, 'artifacts','recorder');
    const statuses = [];
    let failureId: string | undefined, debugLink: string | undefined;
    for (const dir of await fs.readdir(runs)) {
      if (!dir.startsWith('replay-')) continue;
      const agent = path.join(runs,dir,'agent'), records = path.join(agent,'runs');
      const run = path.join(records,(await fs.readdir(records))[0]);
      const attempt = (await fs.readdir(run))[0];
      const data = JSON.parse(await fs.readFile(path.join(run,attempt,'result.json'),'utf8')).data;
      assert.equal(data.cleanup.state,'complete');
      assert.equal((await fs.stat(path.join(agent,attempt+'.released'))).size,0);
      if (data.status === 'failed') failureId = attempt;
      const link = await fs.readFile(path.join(runs,dir,'retest-of.json'),'utf8').catch(() => undefined);
      if (link) {
        if (debugLink) assert.fail('More than one failure debug run');
        assert.equal(data.status,'cancelled');
        const record = JSON.parse(link);
        assert.equal(record.attemptId,attempt);
        debugLink = record.previous;
      }
      statuses.push(data.status);
    }
    assert.ok(failureId);
    assert.equal(debugLink,failureId);
    assert.deepEqual(statuses.sort(),['cancelled','cancelled','failed','passed','passed']);
    console.log('PASS: packaged workbench recorded, replayed, inspected the expected failure, debugged and stopped.');
  } finally {
    clearTimeout(timer); clearTimeout(ready);
    Object.assign(ui, original);
    page.workbenchPage = originalPage;
    await vscode.commands.executeCommand('harmonyosRecorder.stop');
  }
}
