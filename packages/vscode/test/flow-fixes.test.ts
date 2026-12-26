import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestedKey } from '../src/flow-completion';

const header = 'appId: org.example.app\r\n---\r\n';
const selector = (flow: string, key: string) => suggestedKey(flow, flow.lastIndexOf(key), 'unknown-property', 'Unknown Property: ' + key);

test('a one-edit selector fix respects nested argument schemas, line endings and comments', () => {
  for (const typo of ['txet', 'txt', 'texxt', 'tezt']) {
    const flow = header + '- retry:\r\n    maxRetries: 2\r\n    commands:\r\n      - tapOn:\r\n          below:\r\n            ' + typo + ': "登录" # keep\r\n';
    const fix = selector(flow, typo);
    assert.ok(fix, typo);
    assert.equal(fix.replacement, 'text');
    assert.equal(flow.slice(0, fix.from) + fix.replacement + flow.slice(fix.to), flow.replace(typo, 'text'));
  }
});

test('commands can be diagnosed at the colon or start of key but never at a value or obsolete location', () => {
  const flow = header + '- assertVisble: "Welcome"\n';
  const diagnostic = 'Invalid Command: assertVisble: unknown command';
  const offset = flow.indexOf('assertVisble');
  for (const at of [offset, flow.lastIndexOf(':')]) {
    assert.equal(suggestedKey(flow, at, 'invalid-command', diagnostic)?.replacement, 'assertVisible');
    assert.equal(suggestedKey(flow, at, 'FLOW_SYNTAX', diagnostic)?.replacement, 'assertVisible');
  }
  assert.equal(suggestedKey(flow, offset, 'MISSING_SCRIPT', diagnostic), undefined);
  assert.equal(suggestedKey(flow, offset, 'invalid-command', 'Invalid Command: assertVis'), undefined);
  assert.equal(suggestedKey(flow, flow.indexOf('Welcome'), 'invalid-command', diagnostic), undefined);
  assert.equal(suggestedKey(flow.replace('assertVisble', 'assertVisible'), offset, 'invalid-command', diagnostic), undefined);
});

test('no suggestion for valid, ambiguous, duplicate or unrelated YAML keys', () => {
  for (const [content, typo] of [
    ['- tapOn:\n    text: value', 'text'],
    ['- tapOn:\n    text: value\n    txet: other', 'txet'],
    ['- tapOn:\n    txet: [', 'txet'],
    ['- tapOn:\n    txxxxx: value', 'txxxxx'],
    ['- runScript:\n    file: a.js\n    env:\n      txet: user-defined', 'txet'],
    ['- evalScript: |\n    txet: 5', 'txet'],
    ['- tapOn: ok # txet: hi', 'txet'],
    ['- tapOn:\n    "txet": value', 'txet'],
  ]) assert.equal(selector(header + content, typo), undefined, content);
  assert.equal(selector('kind: manifest\n---\n- tapOn:\n    txet: value', 'txet'), undefined);
});
