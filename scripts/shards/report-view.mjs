import { createHash } from 'node:crypto';

const style = `
:root{font:15px/1.55 "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#142941;background:#f6f8fa;--dim:#516782;--line:#d8e1eb;--navy:#142941;--green:#00715d;--blue:#285ca8;--red:#b63528;--ochre:#8e4f08}
*{box-sizing:border-box}body{margin:0}main{margin:auto;max-width:1200px;padding:36px 32px 52px}header,.cap,.tools,.legend,.name,.hint,.trackRow{display:flex;gap:16px;align-items:center}
header,.cap,.tools{justify-content:space-between;flex-wrap:wrap}header{padding-bottom:20px;border-bottom:2px solid var(--navy)}.brand{font-size:14px;font-weight:700;letter-spacing:.3px}
.brand:before{content:"";display:inline-block;width:14px;height:14px;border:3px solid #1a807c;border-radius:4px;box-shadow:4px 4px var(--navy);margin:0 13px 0 1px;vertical-align:-3px}
.small,footer{color:var(--dim);font-size:13px}h1,h2,p{margin:0}h1{font-size:30px;letter-spacing:-.5px}h2{font-size:18px}
.hero{padding:25px 0 18px}.hero .small{margin-top:4px}.status{border-radius:6px;padding:4px 10px;background:#e9eff7;color:var(--dim);font-weight:650;font-size:13px;display:inline-block;white-space:nowrap}
.passed,.recovered,.faster{color:var(--green)}.failed,.regression{color:var(--red)}.incomplete,.edited,.dependencies,.unresolved,.unknown,.slower{color:var(--ochre)}
.status.passed{background:#ddf4ed}.status.failed{background:#ffeded}.status.incomplete{background:#fff1d9}.hero .status{font-size:16px;padding:7px 16px}
.panel{border:1px solid var(--line);border-radius:12px;background:white;overflow:hidden;margin:0 0 22px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr)}.kpis>div{padding:18px 23px}.kpis>div+div{border-left:1px solid var(--line)}
.kpis strong{font:650 28px/1.35 "Segoe UI",sans-serif;display:block;margin:4px 0;font-variant-numeric:tabular-nums;letter-spacing:-.5px}.kpis span{color:var(--dim);font-size:13px}.diff{padding:11px 23px;border-top:1px solid var(--line);background:#f7fbff;font-size:14px}
.chart{padding:20px 24px 18px}.legend{flex-wrap:wrap;gap:14px}.legend span{font-size:12px;color:var(--dim)}.legend span:before{content:"";display:inline-block;height:9px;width:10px;margin-right:6px;border-radius:2px;background:var(--color)}
.prep{--color:#95b0cc}.wait{--color:#e8c378}.run{--color:#128178}.close{--color:#304f7a}.run.failed{--color:#be4c40}.run.incomplete{--color:#a16112}
.axis{position:relative;color:var(--dim);font-size:11px;margin:20px 0 0 106px;height:18px}.axis span{position:absolute;font-variant-numeric:tabular-nums;transform:translateX(-50%)}.axis span:first-child{transform:none}.axis span:last-child{right:0;transform:none}
.lane{padding:9px 0 15px}.lane+.lane{border-top:1px solid var(--line);padding-top:16px}
.slot{flex:0 0 90px;font-weight:650;font-size:15px}.track{flex:1;display:flex;background:repeating-linear-gradient(to right,#c3d3de 0 1px,transparent 1px 25%),#eff3f8;height:20px;border-radius:5px;overflow:hidden}
.segment{background:var(--color);width:var(--pct)}.numbers{display:flex;gap:5px 17px;flex-wrap:wrap;font-variant-numeric:tabular-nums;font-size:13px;color:var(--dim);margin:8px 0 0 106px}
.numbers b{font-weight:600}.reason{margin:9px 0 0 106px;overflow-wrap:anywhere;font-size:13px;color:var(--red)}.hint{margin-top:12px;font-size:13px;color:var(--dim)}
.tools{padding:18px 23px}.controls{display:flex;gap:10px;flex-wrap:wrap}input,select{border:1px solid #bccadc;border-radius:6px;font:inherit;background:white;padding:6px 10px;color:inherit;font-size:14px;max-width:100%}
input{width:218px}input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #286fac;outline-offset:2px}
.table{overflow:auto}table{border-collapse:collapse;width:100%;text-align:left;font-size:14px;font-variant-numeric:tabular-nums;min-width:740px}
th,td{padding:12px 14px;border-top:1px solid var(--line)}th{font-weight:550;background:#f3f6f9;color:var(--dim);white-space:nowrap}tr:hover{background:#f7fcfd}th:first-child,td:first-child{padding-left:23px}
td:last-child,th:last-child{padding-right:23px}.num{text-align:right;white-space:nowrap}.file{width:38%;overflow-wrap:anywhere}.file b{font-weight:650}.file small{color:var(--dim);display:block;font-size:12px}.pin{font-size:11px;color:var(--blue);font-weight:500}.note{border-top:1px solid var(--line);padding:12px 23px}
details{margin:14px 0 20px}
.drill{margin:10px 0 0 106px;font-size:13px}.drill summary{display:list-item;width:fit-content}
.drill summary:hover{text-decoration:underline;text-underline-offset:3px}.drill ul{list-style:none;padding:0;margin:10px 0}
.drill li{display:grid;grid-template-columns:minmax(140px,1fr) 80px minmax(0,2fr) auto;gap:10px;align-items:baseline;padding:8px 12px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}
.drill li:nth-child(odd){background:#f7f9fc}.drill .channel{color:var(--dim);text-align:right}.drill code{font-size:12px}
@media(max-width:820px){.drill{margin-left:0}.drill li{grid-template-columns:minmax(0,1fr) 70px;gap:4px}.drill code,.drill .channel{grid-column:1/-1;text-align:left}}
summary{cursor:pointer;font-weight:600;color:var(--blue)}details li{overflow-wrap:anywhere}footer p+p{margin-top:5px}code{font:13px Consolas,monospace;overflow-wrap:anywhere}
@media(max-width:820px){main{padding:20px 14px 32px}.kpis{grid-template-columns:1fr 1fr}.kpis>div:nth-child(3){border-left:0}.kpis>div:nth-child(n+3){border-top:1px solid var(--line)}.kpis>div{padding:14px}.kpis strong{font-size:22px}.chart{padding:16px}.slot{flex-basis:65px}.axis{margin-left:81px}.numbers,.reason{margin-left:0}.axis span:nth-child(even){display:none}.controls{gap:6px}h1{font-size:24px}.tools{padding:14px}input{width:100%}}
@media print{body{background:white}main{padding:0}.controls,#count{display:none}tr[hidden]{display:table-row}.table{overflow:visible}table{min-width:auto}td,th{font-size:11px;padding:6px}.chart, tr,.kpis{break-inside:avoid}.panel{overflow:visible}*{print-color-adjust:exact}}
`;

// Keep application data in escaped text cells. No untrusted data is evaluated or interpolated into this script.
const behavior = `
const get = id => document.getElementById(id);
const rows = Array.from(get('rows').rows);
function apply(){
  const query = get('search').value.trim().toLowerCase();
  const filter = get('filter').value;
  let visible = 0;
  const sorted = rows.slice();
  if(get('order').value==='time') sorted.sort((a,b)=>Number(b.dataset.ms)-Number(a.dataset.ms));
  for(const row of sorted){
    row.hidden = !(row.dataset.file.toLowerCase().includes(query) &&
      (filter==='all'||(filter==='trouble' && row.dataset.status!=='passed')||
      (filter==='new' && row.dataset.change==='regression')||(filter==='moved' && row.dataset.moved==='true')));
    if(!row.hidden) visible++;
  }
  get('rows').replaceChildren(...sorted);
  get('count').textContent = '显示 '+visible+' / '+rows.length;
  get('empty').hidden = visible!==0;
}
for(const id of ['search','filter','order']) get(id).addEventListener('input',apply);
apply();
`;
const integrity = createHash('sha256').update(behavior).digest('base64');
const escape = s => String(s).replace(/[<>&"']/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[ch]);
const labels = { passed: '通过', failed: '失败', 'not-run': '未运行', unknown: '未确认', incomplete: '结果不完整',
  current: '—', 'different-mode': '口径不同', same: '相同', added: '新增', edited: '入口已改', dependencies: '依赖已改', unresolved: '依赖待定', regression: '新增失败', recovered: '恢复通过' };
const badge = s => `<span class="status ${s}">${labels[s]}</span>`;
const seconds = ms => ms === null ? '—' : (ms / 1000).toFixed(2) + ' s';
const delta = ms => ms === null ? '—' : `<b class="${ms < 0 ? 'faster' : ms > 0 ? 'slower' : ''}">${ms > 0 ? '+' : ''}${seconds(ms)}</b>`;
const segment = (total, value, cls) => `<span class="segment ${cls}" style="--pct:${(100 * (value ?? 0) / Math.max(total, 1)).toFixed(5)}%"></span>`;
const phases = { prep: '准备', wait: '等待其他设备', run: '执行', close: '收尾' };

function details(steps) {
  if (!steps?.length) return '';
  const items = steps.map(s => {
    const location = s.file ? escape(s.file) + (s.line ? ' · ' + s.line + ' 行' : '') : '未唯一定位到源码';
    const retry = s.retry.length ? ' · 尝试 ' + s.retry.join(' / ') : '';
    const problem = s.status === 'failed' ? '失败 · ' : s.waitUnsatisfied ? '等待未满足 · ' : '';
    const backend = s.rpc === null ? '无取树记录' :
      [s.rpc && 'RPC ' + s.rpc, s.hdc && 'HDC ' + s.hdc, s.fallback && '回退 ' + s.fallback].filter(Boolean).join(' · ') || '未取树';
    return `<li><b class="${problem ? 'failed' : ''}">${problem}${escape(s.command || '步骤')}${retry}</b><span class="num">${seconds(s.elapsedMs)}</span>
      <code>${location}</code><span class="channel">${backend}</span></li>`;
  }).join('');
  return `<details class="drill"><summary>查看异常与耗时靠前的操作</summary><ul>${items}</ul><p class="small">先列异常，再列最慢的五个操作。嵌套命令的时间有重叠，不能累加。</p></details>`;
}

const guidance = {
  DEVICE_BUSY: '设备由其他会话使用。本批次未取得会话。请等待原任务交还设备。',
  DEVICE_RECOVERY_REQUIRED: '设备上一次收尾仍需核对。请从原会话恢复入口处理。',
  BATCH_NOT_STARTED: '其他设备没有准备好。这台设备没有运行用例。',
  BATCH_PREPARE_TIMEOUT: '等待所有设备就绪超时。请检查各台连接和会话状态。',
  INPUT_RECHECK_FAILED: '执行前无法确认输入文件仍与计划一致。请保存修改，重新生成计划。',
  INPUTS_CHANGED_DURING_RUN: '结束时未能确认输入文件与计划一致。已保留实际结果，本轮不能用于耗时对照。',
  RELEASE_UNCONFIRMED: '收尾未确认。请先核对原设备会话和清理记录，再决定能否复用。',
  LAYOUT_RPC_LISTENER_MISSING: '未检测到 UITest 监听。请先准备代理，或允许使用普通 HDC。',
  LAYOUT_RPC_UNAVAILABLE: '无法确认本次 RPC 连接。请检查转发和代理准备记录。',
  ASSERTION_FAILED: '断言未通过。请核对执行时的 YAML、截图和等待记录。',
  RESULT_INCOMPLETE: '执行结果与计划未能逐项对应。请核对遗漏或中止的入口。',
};

function lane(s, total) {
  const pending = s.startMs === null && s.readyMs !== null ? s.finishedMs - s.readyMs : null;
  const notAcquired = s.reason === 'DEVICE_BUSY' || s.reason === 'DEVICE_RECOVERY_REQUIRED';
  const spans = [segment(total, s.readyMs ?? s.finishedMs, 'prep'), segment(total, pending ?? s.waitMs, 'wait'),
    segment(total, s.runMs, 'run ' + s.status), segment(total, s.closeMs, 'close')].join('');
  const actual = `<div class="numbers"><b>${s.flows.length} 项</b><span>准备 ${seconds(s.readyMs ?? s.finishedMs)}</span>
    ${s.startMs === null ? '<span>未执行</span>' + (pending === null ? '' : '<span>等待及归还 ' + seconds(pending) + '</span>') :
      `<span>等待 ${seconds(s.waitMs)}</span><span>执行 ${seconds(s.runMs)}</span><span>收尾 ${seconds(s.closeMs)}</span>`}
    <b class="${s.released ? 'passed' : 'incomplete'}">${s.released ? '已释放' : notAcquired ? '未取得会话' : '释放未确认'}</b></div>`;
  const estimate = s.estimatedMs === null ? '' : `<div class="numbers"><span>预计用例合计 ${seconds(s.estimatedMs)}</span>
    <span>历史命中 ${s.flows.filter(f => f.timed).length} / ${s.flows.length}</span></div>`;
  const step = (label, data) => data ? `<span>${label} ${data.sequence !== null ? '#' + (data.sequence + 1) : ''}
    ${escape(data.command || '')} ${data.line ? '第 ' + escape(data.line) + ' 行' : ''} · ${seconds(data.elapsedMs)}</span>` : '';
  const t = s.evidence?.totals;
  const evidence = t ? `<div class="numbers"><span>步骤 ${t.steps}</span><span>RPC 取树 ${t.rpcOk ?? "—"} 次</span>
    <span>HDC 取树 ${t.hdcOk ?? "—"} 次</span><span>回退 ${t.fallbackOk === null ? "—" : t.fallbackOk + t.fallbackFailed} 次</span>
    ${step('最慢步骤', s.evidence.slowest)}${step('失败步骤', s.evidence.failed)}</div>` : '';
  const diagnosis = s.reason && guidance[s.reason] || '请核对该设备的运行记录和 CLI 输出。';
  const diagnostic = s.reason ? `<div class="reason"><code>${escape(s.reason)}</code> · ${diagnosis}</div>` : '';
  return `<div class="lane"><div class="trackRow"><div class="slot">设备 ${s.index}</div>
    <div class="track" aria-hidden="true">${spans}</div></div>${actual}${estimate}${evidence}${diagnostic}${details(s.evidence?.details)}</div>`;
}

function row(f) {
  const moved = f.previousIndex !== null && f.previousIndex !== f.index;
  const position = moved ? f.previousIndex + ' → ' + f.index : String(f.index);
  const slash = f.file.lastIndexOf('/');
  const path = slash < 0 ? '' : `<small>${escape(f.file.slice(0, slash))}/</small>`;
  const prev = f.previousMs !== null ? seconds(f.previousMs) : labels[f.previousStatus] ?? '—';
  return `<tr data-status="${f.status}" data-file="${escape(f.file)}" data-change="${f.change}" data-ms="${f.elapsedMs ?? -1}" data-moved="${moved}">
    <td class="file">${path}<b>${escape(f.file.slice(slash + 1))}</b>${f.pinned ? ' <span class="pin">固定设备</span>' : ''}</td>
    <td class="num">${position}</td><td>${badge(f.status)}</td><td class="num">${seconds(f.elapsedMs)}</td>
    <td class="num">${prev}</td><td class="num">${delta(f.deltaMs)}</td><td class="${f.change}">${labels[f.change]}</td></tr>`;
}

export function renderReview({ current: c, baseline: b, rows, removed }) {
  const checked = c.shards.filter(s => s.released).length;
  const title = c.mode === 'all' ? '每台运行整套用例' : c.shards.length === 1 ? '单设备执行' : '多设备分片';
  const exclusion = {
    DIFFERENT_VARIABLES: '运行参数不同，仅对照结果',
    DIFFERENT_REPLICAS: '复测设备或顺序不同，仅对照结果',
    REPEATED_RECEIPT: '两份报告含同一次执行，未计算耗时差',
  }[b?.excluded];
  const summary = b ? `<div class="diff">对照批次　${b.devices} 台 · ${b.executed} 项 · ${seconds(b.elapsedMs)}　
    ${exclusion || (b.comparableRun ? '批次用时变化 ' + delta(b.deltaMs) :
      b.comparable ? '入口或结果不同，仅逐项比较' : '模式或副本数不同，未计算用时变化')}</div>` : '';
  const axis = [0, 1, 2, 3, 4].map(i => `<span style="${i < 4 ? 'left:' + (25 * i) + '%' : ''}">${seconds(c.elapsedMs * i / 4)}</span>`).join('');
  const legends = Object.entries(phases).map(([cls, name]) => `<span class="${cls}">${name}</span>`).join('');
  const compare = b?.comparable ? '<option value="new">新增失败</option><option value="moved">换过设备序号</option>' : '';
  const missing = !removed.length ? '' : `<details><summary>本轮未包含的对照用例（${removed.length}）</summary><ul>${
    removed.map(f => `<li>设备 ${f.index} · ${escape(f.file)} · ${labels[f.previousStatus]}</li>`).join('')}</ul></details>`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${integrity}'; base-uri 'none'; form-action 'none'">
<title>${labels[c.status]} · Maestro HarmonyOS 回归报告</title>
<style>${style}</style></head><body><main>
<header><div class="brand">Maestro HarmonyOS</div><span class="small">${c.verified ? '已核对各设备回执、输入与步骤记录' : '仅汇总记录，未核验附件'}</span></header>
<div class="hero cap"><div><h1>${title}</h1><p class="small">已选择 ${c.selected} / ${c.total} 个入口 · ${c.shards.length} 台设备 · ${c.executions} 项执行</p></div>${badge(c.status)}</div>
<section class="panel" aria-label="批次概览"><div class="kpis">
<div><span>批次用时</span><strong>${seconds(c.elapsedMs)}</strong><span>含准备、等待和收尾</span></div>
<div><span>通过 / 计划执行</span><strong class="passed">${c.totals.passed} / ${c.executions}</strong><span>${c.mode === 'all' ? '各设备分别计数' : '每个入口只分配一次'}</span></div>
<div><span>失败</span><strong class="${c.totals.failed ? 'failed' : ''}">${c.totals.failed}</strong><span>未运行 ${c.totals['not-run']} · 未确认 ${c.totals.unknown}</span></div>
<div><span>已释放设备</span><strong class="${checked === c.shards.length ? 'passed' : 'incomplete'}">${checked} / ${c.shards.length}</strong>
<span>${checked === c.shards.length ? '每台都已确认收尾' : '复用前先检查设备会话'}</span></div></div>${summary}</section>
<section class="panel chart"><div class="cap"><h2>设备时间线</h2><div class="legend">${legends}</div></div>
<div class="axis" aria-hidden="true">${axis}</div>${c.shards.map(s => lane(s, c.elapsedMs)).join('')}
<p class="hint">各行共用同一时间轴。设备序号按命令行顺序排列。未开始执行时，等待和释放设备的时间合并显示。</p></section>
<section class="panel"><div class="tools"><h2>用例明细　<span id="count" role="status" class="small"></span></h2><div class="controls">
<input type="search" aria-label="筛选路径" id="search" placeholder="按文件名或路径筛选">
<select id="filter" aria-label="结果筛选"><option value="all">全部结果</option><option value="trouble">未通过与未完成</option>${compare}</select>
<select id="order" aria-label="排序"><option value="slot">设备顺序</option><option value="time">耗时从长到短</option></select></div></div>
<div class="table"><table><thead><tr><th>Flow</th><th class="num">设备</th><th>结果</th><th class="num">本轮</th><th class="num">对照</th><th class="num">用时变化</th><th>结果变化</th></tr></thead>
<tbody id="rows">${rows.map(row).join('')}</tbody></table></div><div hidden class="note" id="empty">没有符合筛选条件的入口。</div>
<div class="note small">${c.mode === 'all' ? '同一入口在不同设备上的结果分开计算，按位置对照，设备序号不代表硬件身份。' : '按相对路径对照同名入口。设备列的箭头表示从对照批次到本轮的分配变化。'}</div></section>${missing}
<footer><p>批次计时从建立本次输出目录前开始，到所有工作线程返回为止。CLI 启动、用例规划和外部代理准备单独计时。</p>
<p>仅比较入口与已识别的静态依赖一致、两次均通过的用例。应用版本、测试数据、脚本在运行时读取的内容和设备环境需另行核对。</p></footer>
</main><script>${behavior}</script></body></html>`;
}
