import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { hasFlowHeader } from '../src/yaml-header';

test('block style appId', () => {
  assert.equal(hasFlowHeader('appId: com.demo\n---\n- back'), true);
  assert.equal(hasFlowHeader('appId: com.demo # inline comment\n---\n- back'), true);
});

test('inline mapping appId in any key position', () => {
  assert.equal(hasFlowHeader('{appId: com.demo}\n---\n- back'), true);
  assert.equal(hasFlowHeader('{name: smoke, appId: com.demo}\n---\n- back'), true);
});

test('quoted hash in an inline Flow title preserves the appId key', () => {
  assert.equal(hasFlowHeader("{name: 'Case #2', appId: com.demo} # note\n---\n- back"), true);
  assert.equal(hasFlowHeader('{name: "Case #2", "appId": com.demo}\n---\n- back'), true);
});

test('an appId inside a string or nested mapping is not a Flow header', () => {
  assert.equal(hasFlowHeader("example: 'sample {appId: demo}'\n---\n- back"), false);
  assert.equal(hasFlowHeader('{example: {appId: demo}}\n---\n- back'), false);
});

test('comment lines do not qualify', () => {
  assert.equal(hasFlowHeader('# example {appId: fake}\nservice: internal\n---\n- back'), false);
  assert.equal(hasFlowHeader('# appId: fake\nservice: internal\n---\n- back'), false);
});

test('indented block scalar content does not qualify', () => {
  assert.equal(hasFlowHeader('env:\n  DOC: |\n    appId: fake\n---\n- back'), false);
});

test('preamble comments before separator', () => {
  assert.equal(hasFlowHeader('# license header\n\nappId: com.demo\n---\n- back'), true);
  assert.equal(hasFlowHeader('# license header\n---\nappId: com.demo\n- back'), true);
});

test('plain yaml is rejected', () => {
  assert.equal(hasFlowHeader('service: internal\nreplicas: 2'), false);
});
