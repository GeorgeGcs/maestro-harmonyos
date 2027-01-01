// Read only. The geometry here refers to the selected, already verified
// screenshot. Never route a click to the recorder's action handlers.
window.createTraceReview = function createTraceReview() {
  'use strict';
  const byId = id => document.getElementById(id);
  const panel = byId('layoutReview'), nodes = byId('layoutRows');
  const filter = byId('findLayout'), changes = byId('changesOnly');
  const image = byId('stepFrame'), outline = byId('traceBound');
  const toggle = byId('treeToggle'), note = byId('layoutNote');
  let frame, selected, side, identity;
  const name = row => [row.scope, row.id || row.type].filter(Boolean).join(' / ');
  const summary = row => [name(row), row.type, row.changes.join('、')].join(' ');
  function expanded(on) {
    toggle.textContent = on ? '收起' : '展开';
    toggle.setAttribute('aria-expanded', String(on));
    byId('layoutNodes').hidden = !on;
  }
  function highlight(index, scroll) {
    selected = frame?.rows.find(row => row.index === index);
    outline.hidden = !selected;
    for (const item of nodes.children) {
      const active = Number(item.dataset.index) === index;
      item.setAttribute('aria-pressed',String(active));
      if (active && scroll) item.scrollIntoView({block:'nearest'});
    }
    if (!selected) return;
    const [x,y,right,bottom] = selected.bounds;
    outline.style.left = 100*x/frame.width + '%';
    outline.style.top = 100*y/frame.height + '%';
    outline.style.width = 100*(right-x)/frame.width + '%';
    outline.style.height = 100*(bottom-y)/frame.height + '%';
    note.textContent = name(selected)+' · '+selected.type+' · ['+x+','+y+'] 至 ['+right+','+bottom+']';
  }
  function render(scroll = false) {
    if (!frame) return;
    const query = filter.value.trim().toLowerCase();
    const rows = frame.rows.filter(row => (!changes.checked || row.changes.length) && summary(row).toLowerCase().includes(query));
    const items = rows.map(row => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.index = row.index;
      button.style.paddingInlineStart = (8 + 6 * Math.min(row.depth, 8))+'px';
      button.title = name(row)+' · '+row.type+' · '+row.bounds.join(', ');
      const title = document.createElement('span'), info = document.createElement('small');
      title.textContent = name(row);
      info.textContent = row.changes.length ? row.changes.join('、') : row.id ? row.type : '';
      if (row.changes.length) info.className = 'mh-changed';
      button.append(title,info);
      button.addEventListener('click',() => highlight(row.index,false));
      button.addEventListener('focus',() => highlight(row.index,false));
      return button;
    });
    nodes.replaceChildren(...items);
    const visible = rows.find(row => row.index === selected?.index);
    note.textContent = !rows.length ? '当前筛选下没有找到控件。' :
      '点击截图选中一项，或从列表查看位置。仅比较可唯一配对的 ID。';
    highlight(visible?.index,scroll);
  }
  function clear() {
    frame = selected = side = identity = undefined;
    panel.hidden = true;
    outline.hidden = true;
    image.classList.remove('can-inspect');
    nodes.replaceChildren();
    note.textContent = '';
  }
  function present(id, layouts, nextSide) {
    const same = identity === id;
    const prior = same && selected;
    if (!same) {
      filter.value = '';
      changes.checked = false;
      expanded(true);
    }
    identity = id;
    frame = nextSide && layouts?.[nextSide];
    const title = byId('layoutPhase'), facts = byId('layoutFacts');
    toggle.hidden = !frame;
    panel.hidden = !layouts;
    image.classList.toggle('can-inspect',!!frame);
    if (!frame) {
      if (!layouts) { clear(); return; }
      title.textContent = '控件树';
      facts.textContent = '找不到与当前截图匹配的布局。';
      expanded(false); outline.hidden = true; selected = side = undefined;
      nodes.replaceChildren();
      return;
    }
    if (same && side === undefined) expanded(true);
    const paired = side === nextSide ? prior?.index : prior?.peer;
    selected = frame.rows.find(row => row.index === paired);
    side = nextSide;
    if (!same) changes.checked = frame.changed > 0;
    if (selected && !selected.changes.length) changes.checked = false;
    if (selected && !summary(selected).toLowerCase().includes(filter.value.toLowerCase().trim())) filter.value = '';
    const titleByPhase = {before:'操作前', after:'操作后', failure:'失败时'};
    title.textContent = titleByPhase[frame.phase]+'控件树';
    facts.textContent = (layouts.before && layouts.after ? frame.changed+' 项变化 · ' : '缺少配对布局 · ')+
      (frame.rows.length < frame.count ? '列出 '+frame.rows.length+' / '+frame.count+' 项 · ' : '')+
      (frame.ambiguous ? frame.ambiguous+' 项身份不明 · ' : '')+
      '图树间隔 '+Math.abs(frame.shotAt-frame.at)+' ms';
    facts.title = '截图和布局分开采集。相同 ID 在两份布局都能唯一定位时才比较。同名控件按容器区分。';
    render(true);
  }
  toggle.addEventListener('click',()=>expanded(toggle.getAttribute('aria-expanded') !== 'true'));
  changes.addEventListener('change',()=>render());
  filter.addEventListener('input',()=>render());
  image.addEventListener('click',event => {
    if (!frame || panel.hidden || image.naturalWidth !== frame.width || image.naturalHeight !== frame.height) return;
    const box = image.getBoundingClientRect();
    const x = (event.clientX-box.left)*frame.width/box.width;
    const y = (event.clientY-box.top)*frame.height/box.height;
    const area = ({bounds:[l,t,r,b]}) => (r-l)*(b-t);
    const hits = frame.rows.filter(({bounds:[l,t,r,b]}) => l <= x && x < r && t <= y && y < b);
    // Prefer the smallest distinct control. Repeated clicks cycle through its ancestors.
    hits.sort((a,b) => area(a)-area(b) || Number(!!b.id)-Number(!!a.id) || b.depth-a.depth);
    const index = hits.findIndex(row => row.index === selected?.index);
    selected = hits.length ? hits[(index+1)%hits.length] : undefined;
    filter.value = ''; changes.checked = false;
    expanded(true);
    render(true);
    if (!selected) note.textContent = '该点没有可定位的已归档控件。';
  });
  return { clear, present };
};
