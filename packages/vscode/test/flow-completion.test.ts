import { strict as assert } from 'node:assert';
import test from 'node:test';
import { parseAllDocuments } from 'yaml';
import { completeFlow } from '../src/flow-completion';

const header = 'appId: org.example.app\n---\n';

function choices(body: string, flowHeader = header): Record<string, string> {
  const marked = flowHeader + body;
  const offset = marked.indexOf('^');
  assert.ok(offset >= 0);
  const result = completeFlow(marked.slice(0, offset) + marked.slice(offset + 1), offset);
  return Object.fromEntries((result?.choices ?? []).map(choice => [choice.name, choice.text]));
}

test('command completion preserves shorthand and bare syntax, including inside runFlow', () => {
  assert.equal(choices('- tap^').tapOn, 'tapOn:');
  assert.equal(choices('  - tap^', '---\r\n"appId": org.example.app\r\n--- # steps\r\n').tapOn, 'tapOn:');
  assert.equal(choices('- hi^').hideKeyboard, 'hideKeyboard');
  assert.equal(choices('- input^').inputText, 'inputText: ');
  assert.equal(choices('- runFlow:\n    commands:\n      - setOr^').setOrientation, 'setOrientation: ');
});

test('selector completion follows the actual YAML path and excludes sibling keys already present', () => {
  const selector = choices('- scrollUntilVisible:\n    element:\n      childOf:\n        ^\n        id: list\n    timeout: 2000');
  assert.equal(selector.text, 'text: ');
  assert.equal(selector.id, undefined);
  assert.equal(selector.timeout, undefined);
  assert.equal(choices('- tapOn:\n    containsDescendants:\n      - id: row\n        te^').text, 'text: ');
  assert.equal(choices('- launchApp:\n    url: org.example.app\n    ^').appId, undefined);
});

test('enum and boolean values use upstream spellings for scalar and object forms', () => {
  assert.deepEqual(choices('- swipe:\n    direction: d^'), { DOWN: 'DOWN' });
  assert.deepEqual(choices('- setOrientation: land^'), { LANDSCAPE_LEFT: 'LANDSCAPE_LEFT', LANDSCAPE_RIGHT: 'LANDSCAPE_RIGHT' });
  assert.deepEqual(choices('- tapOn:\n    optional: f^'), { false: 'false' });
  assert.deepEqual(choices('- pressKey: volume d^'), { 'Volume Down': 'Volume Down' });
  assert.deepEqual(choices('- takeScreenshot:\n    cropOn:\n      traits: sq^'), { SQUARE: 'SQUARE' });
  assert.equal(choices('- swipe:\n    start: 50%,50%\n    ^').direction, undefined);
  assert.equal(choices('- runFlow:\n    file: child.yaml\n    ^').commands, undefined);
});

test('ordinary YAML, arbitrary maps, and command-like literal text have no Maestro completions', () => {
  assert.deepEqual(choices('- tap^', 'example: "appId: org.example.app"\n---\n'), {});
  assert.deepEqual(choices('- runFlow:\n    env:\n      ta^'), {});
  assert.deepEqual(choices('- inputText: |-\n    - tap^'), {});
  assert.deepEqual(choices('- runFlow:\n    env:\n      commands:\n        - tap^'), {});
});

test('first key of a descendant list item completes against that selector only', () => {
  const body = '- tapOn:\n    containsDescendants:\n      - id: previous\n      - ^\n        text: current';
  const options = choices(body);
  assert.equal(options.id, 'id: ');
  assert.equal(options.text, undefined);
  assert.equal(options.tapOn, undefined);
  assert.equal(choices(body.replace('- ^', '- ch^')).childOf, 'childOf: ');
  assert.deepEqual(choices('- runFlow:\n    env:\n      ITEMS:\n        - te^'), {});
});

test('completion after a colon inserts valid YAML and preserves the line comment', () => {
  const marked = header + '- swipe:\r\n    direction:^  # move the list\r\n';
  const offset = marked.indexOf('^');
  const source = marked.replace('^', '');
  const result = completeFlow(source, offset);
  assert.ok(result);
  const choice = result.choices.find(choice => choice.name === 'DOWN');
  assert.ok(choice);
  const completed = source.slice(0, result.start) + choice.text + source.slice(offset);
  assert.match(completed, /direction: DOWN  # move the list\r\n/);
  const doc = parseAllDocuments(completed)[1];
  assert.deepEqual(doc.errors, []);
  assert.deepEqual(doc.toJS(), [{ swipe: { direction: 'DOWN' } }]);
  assert.equal(choices('- swi^  # gestures').swipe, 'swipe:');
  assert.deepEqual(choices('- swi^more'), {});
});
