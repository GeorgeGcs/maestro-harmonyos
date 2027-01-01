import { strict as assert } from 'node:assert';
import test from 'node:test';
import { completeFlow } from '../src/flow-completion';
import { commandHelp, diagnosticHint, helpAt, helpOnLine } from '../src/flow-help';

const header = 'appId: org.example.app\n---\n';

test('explain experimental and blocked commands without extending the YAML schema', () => {
  for (const command of ['clearState', 'setPermissions', 'setOrientation', 'addMedia', 'startRecording', 'stopRecording', 'assertDarkMode', 'assertLightMode']) {
    assert.equal(commandHelp(command)?.kind, '实验性', command);
  }
  for (const command of ['setDarkMode', 'toggleDarkMode',
    'setLocation', 'travel', 'toggleAirplaneMode', 'setAirplaneMode', 'clearKeychain']) {
    assert.equal(commandHelp(command)?.kind, '未支持', command);
  }
  const line = header + '- installApp: sample.hap';
  assert.equal(helpAt(line, line.indexOf('installApp'))?.kind, '语法限制');
  assert.deepEqual(completeFlow(header + '- inst', header.length + 6)?.choices, []);
  assert.equal(commandHelp('tapOn'), undefined);
});

test('conditions apply to nested commands, bare steps and launch settings only', () => {
  const valid = [
    ['- startRecording: name', 'startRecording', 'FFmpeg'],
    ['- stopRecording', 'stopRecording', 'host-frames'],
    ['- launchApp:\n    permissions:\n      foo: allow', 'permissions', 'API 26'],
    ['- launchApp:\n    clearKeychain: true', 'clearKeychain', '钥匙串'],
    ['- doubleTapOn:\n    id: pad\n    delay: 100', 'delay', '分两次派发'],
    ['- runFlow:\n    commands:\n      - repeat:\n          commands:\n            - clearState', 'clearState', '本地数据'],
    ['- retry:\n    commands:\n      - setOrientation: PORTRAIT', 'setOrientation', 'RPC'],
  ];
  for (const [body, key, note] of valid) {
    const text = header + body, start = text.indexOf(key);
    const help = helpAt(text, start + 1);
    assert.ok(help?.detail.includes(note), body);
    assert.deepEqual([help?.start, help?.end], [start, start + key.length]);
  }
  const start = 'appId: com.example\nonFlowStart:\n  - clearState\n---\n- launchApp';
  assert.equal(helpAt(start, start.indexOf('clearState'))?.kind, '实验性');
  for (const source of [header + '- tapOn: clearState', header + '- launchApp: # clearState',
    header + '- inputText: |\n    - clearState', 'appId: clearState\n---\n- launchApp',
    'name: dummy\n---\n- clearState', header + '- runFlow:\n    env:\n      clearState: true',
    header + '- tapOn:\n    childOf:\n      id: clearState', header + '- clearState\n' + ' '.repeat(1024 * 1024)]) {
    assert.equal(helpAt(source, source.indexOf('clearState')), undefined);
  }
  const text = header + '- launchApp:\n    per';
  const field = completeFlow(text, text.length)?.choices.find(item => item.name === 'permissions');
  assert.equal(field?.helpKey, 'setPermissions');
  assert.equal(field?.text, 'permissions: ');
});

test('only a single explicit HarmonyOS permission offers a decision', () => {
  function options(tail: string) {
    const text = header + tail;
    return completeFlow(text, text.length)?.choices.map(c => [c.name, c.helpKey]);
  }
  for (const owner of ['launchApp', 'setPermissions']) {
    const start = '- ' + owner + ':\n    permissions:\n      ';
    assert.deepEqual(options(start + 'ohos.permission.CAMERA: '), [['allow', 'setPermissions'], ['deny', 'setPermissions']]);
    assert.deepEqual(options(start + 'ohos.permission.MICROPHONE: d'), [['deny', 'setPermissions']]);
    for (const key of ['camera', 'ohos.permission.any', 'ohos.permission.2', 'ohosXpermissionXCAMERA']) {
      assert.equal(options(start + key + ': '), undefined);
    }
    assert.equal(options(start + 'ohos.permission.CAMERA: allow\n      ohos.permission.MICROPHONE: '), undefined);
    const flow = header + start + 'ohos.permission.CAMERA: allow';
    assert.match(helpAt(flow, flow.indexOf('CAMERA'))!.detail, /API 26/);
    assert.match(helpOnLine(flow, 3)!, /user_grant/);
    assert.match(helpOnLine(flow, 5)!, /allow/);
  }
  assert.equal(options('- runFlow:\n    env:\n      ohos.permission.CAMERA: '), undefined);
  assert.match(helpOnLine(header + '- launchApp:\n    clearKeychain: true', 3)!, /钥匙串/);
  assert.equal(helpOnLine(header + '- launchApp:\n    clearKeychain: false', 3), undefined);
  assert.match(helpOnLine(header + '- openLink:\n    autoVerify: true', 3)!, /autoVerify/);
});

test('pressKey marks 21 unavailable options without hiding cross-platform enum values', () => {
  for (const entry of ['- pressKey: ', '- pressKey:\n    key: ', '- repeat:\n    commands:\n      - pressKey: ']) {
    const text = header + entry;
    const choices = completeFlow(text, text.length)!.choices;
    const blocked = choices.filter(item => item.helpKey && commandHelp(item.helpKey)?.kind === '未支持');
    assert.equal(choices.length, 30);
    assert.equal(blocked.length, 21);
    assert.ok(blocked.some(item => item.name === 'Lock'));
    assert.ok(!blocked.some(item => item.name === 'Power'));
    assert.ok(blocked.some(item => item.name === 'Remote Dpad Up'));
  }
  for (const [source, token] of [['- pressKey: "Remote Dpad Left"', 'Dpad'], ['- pressKey:\n    key: lock', 'lock'],
    ['- action: clearKeychain', 'clearKeychain'], ['- openLink:\n    link: "https://example.org"\n    autoVerify: true', 'true']]) {
    const text = header + source;
    assert.equal(helpAt(text, text.lastIndexOf(token))?.kind, '未支持', source);
  }
  for (const body of ['- tapOn: Lock', '- inputText: "Remote Dpad Left"', '- pressKey: Enter',
      '- openLink:\n    autoVerify: false', '- launchApp:\n    clearKeychain: false']) {
    const text = header + body;
    assert.equal(helpAt(text, text.lastIndexOf(' ') + 1), undefined);
  }
});
test('value and argument help stays scoped to the owning command and the CLI-reported line', () => {
  const choices = (tail: string) => completeFlow(header + tail, header.length + tail.length)!.choices;
  assert.equal(choices('- openLink:\n    ').find(c => c.name === 'browser')!.helpKey, 'openLink.browser');
  assert.equal(choices('- openLink:\n    autoVerify: ').find(c => c.name === 'true')!.helpKey, 'openLink.autoVerify.true');
  assert.equal(choices('- action: ').find(c => c.name === 'clearKeychain')!.helpKey, 'clearKeychain');
  assert.equal(commandHelp('assertWithAI')?.kind,'外部服务');
  const src = (header + '- action: clearKeychain\n- pressKey: Lock\n- tapOn: clearKeychain\n- openLink:\n    browser: true').replaceAll('\n','\r\n');
  assert.match(helpOnLine(src, 3)!,/钥匙串/);
  assert.match(helpOnLine(src, 4)!,/Enter/);
  assert.equal(helpOnLine(src, 5),undefined);
  assert.match(helpOnLine(src, 6)!,/HTTP/);
  assert.equal(helpOnLine(src, 200),undefined);
});

test('diagnostic hints only read checked platform inputs once and cannot reclassify syntax errors', () => {
  const calls: string[] = [];
  const hint = diagnosticHint(file => {
    calls.push(file);
    return file === 'nested/item.yaml' ? header + '- pressKey: Lock\n- launchApp:\n    clearKeychain: true' : undefined;
  });
  const event = { file: 'nested/item.yaml', line: 3, code: 'UNSUPPORTED_COMMAND' };
  assert.equal(hint({ ...event, code:'FLOW_SYNTAX' }), undefined);
  assert.equal(hint({ ...event, line:undefined }), undefined);
  assert.equal(calls.length, 0);
  assert.match(hint(event)!, /尚未映射/);
  assert.match(hint({ ...event, line:4, code:'INVALID_ARGUMENT' })!, /钥匙串/);
  for (let i = 0; i < 2; i++) assert.equal(hint({ ...event, file:'other/item.yaml' }), undefined);
  assert.deepEqual(calls, ['nested/item.yaml','other/item.yaml']);
});
