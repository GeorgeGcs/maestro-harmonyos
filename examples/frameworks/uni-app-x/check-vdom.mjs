import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Run only against the page compiled from this sample in your own uni-app x project.
if (process.argv.length !== 3) throw new Error('Specify the generated assets/pages/index/index.js');
const file = pathToFileURL(resolve(process.argv[2]));
globalThis.Vue = createRequire(file)('vue');
const { default: page } = await import(file);
assert.equal(typeof page.render, 'function', 'Expected the VDOM build of the sample');

const state = page.data();
const methods = {};
for (const [name, fn] of Object.entries(page.methods)) {
  methods[name] = fn.bind(state);
  state[name] = methods[name];
}

const cache = [];
function find(id) {
  const root = page.render({}, cache, {}, {}, state, methods);
  const matches = root.children.filter(node => node.props?.id === id);
  assert.equal(matches.length, 1, id);
  return matches[0];
}
const click = id => find(id).props.onClick({});
const count = n => assert.equal(find('counter.value').children, '计数 ' + n);

// Vue attaches v-model directives only while an instance renders. Use an
// in-memory render context, then drive the generated callbacks explicitly.
const { renderToString } = createRequire(file)('vue/server-renderer');
await renderToString(Vue.createSSRApp({
  render() {
    count(0);
    assert.equal(find('counter.add').children, '增加一次');
    click('counter.add');
    count(1);
    click('counter.language');
    assert.equal(find('counter.add').children, 'Add once');
    click('counter.add');
    count(2);
    assert.equal(find('loadingExample').props.loading, true);
    assert.equal(find('loadingExample').props.disabled, true);
    assert.equal(find('disabledExample').props.disabled, true);
    assert.equal(find('testButton').props.disabled, false);
    click('counter.toggle');
    assert.equal(find('testButton').props.disabled, true);
    // Directly invoking the handler checks its guard, not native event dispatch.
    click('testButton');
    count(2);
    click('counter.toggle');
    assert.equal(find('testButton').props.disabled, false);
    click('testButton');
    count(3);
    assert.equal(typeof find('reference').props['onUpdate:modelValue'], 'function');
    assert.equal(find('savedNote').children, '已保存 无');
    find('reference').props['onUpdate:modelValue']('Maestro22');
    click('confirmNote');
    assert.equal(find('savedNote').children, '已保存 Maestro22');
    return null;
  },
}));
console.log('uni-app x VDOM sample passed (Vue ' + globalThis.Vue.version + '). No device was used.');
