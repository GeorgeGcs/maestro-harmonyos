import { strict as assert } from 'node:assert';
import test from 'node:test';
import { completeFlow } from '../src/flow-completion';
import { commandHelp, helpAt } from '../src/flow-help';

const header = 'appId: org.example.app\n---\n';

test('explain experimental and blocked commands without extending the YAML schema', () => {
  for (const command of ['clearState', 'setPermissions', 'setOrientation', 'addMedia', 'startRecording', 'stopRecording']) {
    assert.equal(commandHelp(command)?.kind, '实验性', command);
  }
  for (const command of ['assertDarkMode', 'assertLightMode', 'setDarkMode', 'toggleDarkMode',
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
