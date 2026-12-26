import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { impactQuery, impactSummary, impactWatcher, parseImpact, recommended, workspacePath, type ImpactReport } from '../src/flow-impact';
import { pathKey } from '../src/file-path';

const root = path.resolve('example');
const query = impactQuery(root, ['a', 'b', 'a'], ['child.yaml']);
function report(): ImpactReport {
  return { schemaVersion: 1, protocol: 'maestro.harmonyos.impact', includeTags: [], excludeTags: [], changed: ['child.yaml'],
    suites: ['a', 'b'].map(suite => ({ suite, config: null, status: 'exact', reasons: [], inputs: [suite + '/same.yaml', 'child.yaml'],
      entries: [{ file: suite + '/same.yaml', direct: false, ordered: false, recording: suite === 'b', affected: true, truncated: false,
        paths: [[{ from: suite + '/same.yaml', to: 'child.yaml', line: 3, kind: 'flow', conditional: true }]] }] })) };
}
const decode = (value: ImpactReport, code = 0) => parseImpact({ code, stdout: JSON.stringify(value), output: '' }, query);

test('archive copies do not invalidate a default suite but real dependencies and configured globs do', () => {
  const data = report();
  const key = (file: string) => pathKey(path.join(root, file));
  const tracked = new Set(['a/same.yaml', 'b/same.yaml', 'external/child.yaml', 'a/artifacts/explicit.yaml', 'b/shared/image.png'].map(key));
  const watch = impactWatcher(root, data, tracked);
  for (const name of ['a', 'a/new.yml', 'a/config.yaml', 'external/child.yaml', 'external',
    'a/artifacts/explicit.yaml', 'b/shared/image.png', 'b/shared']) assert.ok(watch(key(name)), name);
  for (const name of ['a/artifacts/copied.yaml', 'b/nested/new.yaml', 'c/other.yml', 'ab/test.yaml']) assert.ok(!watch(key(name)), name);
  data.suites[1].config = 'b/config.yml';
  const configured = impactWatcher(root, data, tracked);
  assert.ok(configured(key('b/nested/new.yaml')));
  assert.ok(!configured(key('a/artifacts/copied.yaml')));
});

test('selection is relative, normalized, deduplicated and bounded', () => {
  assert.deepEqual(query, { suites: ['a', 'b'], changed: ['child.yaml'] });
  assert.deepEqual(impactQuery(root, [root], ['a/../b.yaml']), { suites: ['.'], changed: ['b.yaml'] });
  for (const s of ['../other.yaml', 'D:/other.yaml', 'a\\..\\b', 'a//b', '/here', '', 'x\u0000']) {
    assert.ok(!workspacePath(s));
  }
  assert.throws(() => impactQuery(root, ['..'], []));
  assert.throws(() => impactQuery(root, ['.'], Array.from({ length: 201 }, (_, n) => 'file' + n)));
});

test('same names stay separate, full scope widens and blocked scopes never produce runnable recommendations', () => {
  const value = report(), second = value.suites[1];
  assert.equal(impactSummary(decode(value)).selected.length, 2);
  second.entries[0].affected = false;
  second.entries[0].paths = [];
  assert.equal(impactSummary(decode(value)).selected.length, 1);
  second.status = 'full';
  second.reasons = [{ code: 'CONFIG_CHANGED', file: 'b/config.yaml' }];
  assert.equal(impactSummary(decode(value, 3)).selected.length, 2);
  second.status = 'blocked';
  assert.ok(impactSummary(decode(value, 1)).blocked);
  assert.deepEqual(recommended(second, true), []);
});

test('mismatched CLI inputs, status, traversal and broken reference chains are rejected', () => {
  for (const change of [
    (r: ImpactReport) => r.suites.pop(),
    (r: ImpactReport) => r.suites.reverse(),
    (r: ImpactReport) => r.changed.push('extra'),
    (r: ImpactReport) => r.suites[0].entries.push(r.suites[0].entries[0]),
    (r: ImpactReport) => r.suites[1].entries[0].paths[0][0].from = 'other.yaml',
    (r: ImpactReport) => r.suites[0].entries[0].paths[0][0].to = '../child.yaml',
    (r: ImpactReport) => r.suites[0].entries[0].paths[0][0].line = 0,
    (r: ImpactReport) => r.suites[0].inputs.push('/tmp/other'),
    (r: ImpactReport) => r.suites[0].entries[0].affected = false,
    (r: ImpactReport) => Object.assign(r.suites[0], { deviceId: 'sample' }),
  ]) {
    const value = report();
    change(value);
    assert.throws(() => decode(value));
  }
  assert.throws(() => decode(report(), 1));
  assert.throws(() => parseImpact({ code: 2, stdout: '', output: "Unknown command: 'harmonyos-impact'" }, query), /不支持/);
});
