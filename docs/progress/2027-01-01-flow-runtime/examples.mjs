// Count source declarations, not execution evidence. Only visit Maestro command lists.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = new URL('../../../', import.meta.url);
const require = createRequire(new URL('packages/vscode/package.json', root));
const { isMap, isScalar, isSeq, parseAllDocuments, LineCounter } = require('yaml');
const support = require('./src/harmonyos-command-support.json');
const schema = require('./src/flow-command-schema.json');
assert.equal(support.upstreamCommit, schema.upstreamCommit);
const locations = new Map(schema.commands.map(command => [command.name, []]));
const inputs = execFileSync('git', ['ls-files', '-z', '--', 'examples/*.yaml', 'examples/*.yml'],
  { cwd: fileURLToPath(root), encoding: 'utf8' }).split('\0').filter(Boolean).sort();
assert.ok(inputs.length, 'Run from a Git checkout with tracked examples.');
for (const file of inputs) {
  const counter = new LineCounter();
  const path = fileURLToPath(root) + file;
  assert.ok(lstatSync(path).isFile() && lstatSync(path).size <= 1024 * 1024, file);
  const docs = parseAllDocuments(readFileSync(path, 'utf8'), { lineCounter:counter, prettyErrors:false });
  assert.ok(docs.every(doc => !doc.errors.length), file);
  function visit(list) {
    if (list == null) return;
    assert.ok(isSeq(list), file);
    for (const item of list.items) {
      const pair = isMap(item) ? item.items[0] : undefined;
      const node = pair?.key ?? item;
      assert.ok(isScalar(node) && locations.has(node.value), file + ' unrecognized command ' + String(node?.value));
      locations.get(node.value).push(file + '#L' + counter.linePos(node.range[0]).line);
      if (['runFlow','repeat','retry'].includes(node.value) && isMap(pair?.value)) visit(pair.value.get('commands', true));
    }
  }
  if (isMap(docs[0]?.contents)) {
    for (const name of ['onFlowStart', 'onFlowComplete']) visit(docs[0].contents.get(name,true));
  }
  visit(docs.at(-1)?.contents);
}
const covered = [...locations.entries()].filter(([, entries]) => entries.length > 0);
const added = covered.filter(([, entries]) => entries.every(path => path.startsWith('examples/command-lab/')));
console.log(inputs.length + ' files, ' + covered.length + ' of ' + locations.size + ' command names found');
console.log('Only used in the command lab:', added.map(([name]) => name).sort().join(', '));
for (const state of new Set(Object.values(support.commands))) {
  const inCategory = name => support.commands[name] === state;
  console.log(state, covered.filter(([name]) => inCategory(name)).length + '/' + [...locations.keys()].filter(inCategory).length);
}
for (const name of [...locations.keys()].sort()) {
  const uses = locations.get(name);
  const example = uses.find(s => s.startsWith('examples/command-lab/')) ?? uses[0];
  console.log(name, support.commands[name], uses.length, example ?? '-');
}
