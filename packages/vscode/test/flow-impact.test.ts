import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { impactQuery, impactSummary, impactWatcher, parseImpact, recommended, recommendedRun, revisionError, workspacePath, type ImpactReport } from '../src/flow-impact';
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

test('a clean Git query is an empty recommendation, while manual listing still lists every entry', () => {
  const gitQuery = impactQuery(root, ['a', 'b'], [], 'HEAD');
  const value = report();
  const head = '1'.repeat(40);
  value.git = { base: head, head };
  value.changed = [];
  for (const s of value.suites) { s.entries[0].paths = []; s.entries[0].affected = false; }
  const read = (data: ImpactReport) => parseImpact({ code: 0, stdout: JSON.stringify(data), output: '' }, gitQuery);
  assert.deepEqual(recommendedRun(read(value)).selected, []);
  assert.match(recommendedRun(read(value)).label, /未发现改动/);
  const list = { ...value, git: undefined };
  assert.equal(impactSummary(list).selected.length, 2);
  assert.throws(() => recommendedRun(list), /选择改动/);
  assert.throws(() => read(list));
  assert.throws(() => decode({ ...report(), git: { base: head, head } }));
  for (const bad of ['HEAD..topic', 'a b', '--help', 'HEAD\n', ':path', '', '1'.repeat(256)]) {
    assert.ok(revisionError(bad));
    assert.throws(() => impactQuery(root, ['a'], [], bad));
  }
  for (const ref of ['HEAD', 'HEAD~2', 'HEAD^', 'origin/main', 'fix/abc-123', head]) assert.equal(revisionError(ref), undefined);
  assert.throws(() => impactQuery(root, ['a'], ['child.yaml'], 'HEAD'));
  assert.throws(() => read({ ...value, git: { head, base: '2'.repeat(40) } }));
  assert.throws(() => read({ ...value, git: { head: 'a', base: 'a' } }));
  assert.throws(() => read({ ...value, changed: ['../outside.yaml'] }));
  assert.throws(() => read({ ...value, changed: ['a.js', 'a.js'] }));
  assert.throws(() => read({ ...value, changed: Array.from({ length: 201 }, (_, i) => i + '.js') }));
});

test('recommendations expand ordered and configured suites, with no implicit run of overlapping entries', () => {
  const value = report();
  const [suite, b] = value.suites;
  suite.entries.push({ ...suite.entries[0], file: 'a/also.yaml', affected: false, paths: [] });
  suite.inputs.push('a/also.yaml');
  const partial = recommendedRun(decode(value));
  assert.equal(partial.selected.length, 2);
  assert.match(partial.details, /单独运行/);
  assert.match(partial.details, /录屏/);
  suite.config = 'a/config.yaml';
  assert.equal(recommendedRun(decode(value)).selected.length, 3);
  suite.config = null;
  suite.entries[1].ordered = true;
  assert.equal(recommendedRun(decode(value)).selected.length, 3);
  suite.entries[0].affected = false;
  suite.entries[0].paths = [];
  assert.deepEqual(recommendedRun(decode(value)).selected.map(e => e.file), ['b/same.yaml']);
  assert.throws(() => recommendedRun({ ...value, suites: [b, b] }), /重复/);
  assert.throws(() => recommendedRun({ ...value, suites: [b, { ...suite, status: 'error' }] }), /诊断/);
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
