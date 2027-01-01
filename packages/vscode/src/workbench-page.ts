const paths = {
 record:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
 debug:'M5 4v16l12-8z M17 4h4v4m0 8v4h-4',
 report:'M4 3h11l5 5v13H4z M14 3v6h6M8 17v-4m4 4V9m4 8v-3',
 play:'M6 4v16l13-8z',pause:'M8 5v14M16 5v14',stop:'M5 5h14v14H5z',
 over:'M3 13a9 9 0 0 1 17-3M15 10h6V4M13 17a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
 into:'M12 3v10m-5-5 5 5 5-5M13.5 19a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
 out:'M12 14V4M7 9l5-5 5 5M13.5 19a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
 tick:'M4 12l5 5L20 6',ok:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
 nope:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9l6 6m0-6-6 6',
 hollow:'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0',right:'m9 6 6 6-6 6',
 next:'M3 12h17m-7-7 7 7-7 7',up:'M12 20V3m-6 6 6-6 6 6',arrow:'M4 4h11v4h5l-9 11-9-11h5V4',
 file:'M5 3h9l5 5v13H5zM14 3v6h5M9 12l3 3 3-3m-3 3v3',
 yaml:'M5 5l7 8 7-8M12 13v6',stack:'M12 3 2 8l10 5 10-5L12 3zM2 12l10 5 10-5M2 16l10 5 10-5',
 watch:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
 steps:'m3 6 2 2 3-4M11 6h10M3 12l2 2 3-4M11 12h10M3 18l2 2 3-4M11 18h10',
 phone:'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM10 18h4',
 cross:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
 layer:'M6 3v12c0 2 1 3 3 3h9m-4-4 4 4-4 4',folder:'M2 5h8l2 3h10v12H2z',
 care:'M12 22V12m0 0 4 4m-4-4-4 4M6 10H3V3h18v7h-3',
 shield:'M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5L12 2zM8 12l3 3 5-6',
 pointer:'M5 3l15 11-7 1-3 6z',undo:'M4 10h10a6 6 0 0 1 0 12h-3M9 5l-5 5 5 5',
 restart:'M3 10a9 9 0 1 1 1 7M3 4v6h6',info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v6M12 7v.2',
 lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
 chip:'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3',
 list:'M5 6h.1M5 12h.1M5 18h.1M10 6h11M10 12h11M10 18h11',
 inspect:'M15 15l6 6M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M7 10h6m-3-3v6'
} as const;

type Icon = keyof typeof paths;
function icon(name: Icon, size = 16): string {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${['play', 'stop'].includes(name) ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[name]}"/></svg>`;
}
function tool(id: string, title: string, name: Icon, cls = '', text = title): string {
  return `<button id="${id}" title="${title}" aria-label="${title}" class="${cls}">${icon(name)}<span>${text}</span></button>`;
}
function band(name: Icon, title: string, extra = ''): string {
  return `<div class="mh-band"><span class="mh-row">${icon(name)}${title}</span>${extra}</div>`;
}

/** Host-provided assets only. No project, source or device data enters the HTML template. */
export function workbenchPage(host: 'vscode' | 'web', nonce: string, asset: (name: string) => string, styleSource: string): string {
  const scripts = ['geometry.js', 'trace-view.js', 'workbench.js', ...(host === 'web' ? ['web-transport.js'] : []), 'recorder.js'];
  const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src ${styleSource}; script-src 'nonce-${nonce}';${host === 'web' ? " connect-src 'self';" : ''}`;
  return `<!doctype html><html lang="zh-CN" data-host="${host}"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<link rel="stylesheet" href="${asset('recorder.css')}"><title>Maestro HarmonyOS</title></head>
<body><main id="mh-workbench" data-mode="record" aria-label="Maestro HarmonyOS 工作台">
<header class="mh-mast">
  <div class="mh-title"><svg width="29" height="29" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path fill="#86D7FF" d="M2 26V6l6-3 8 13L24 3l6 3v20l-6 3V14l-8 12-8-12v15z"/>
        <path fill="#4189FF" d="M8 3v11L2 26V6zm16 0v11l6 12V6z"/>
        <path fill="#fff" d="m8 3 8 13 8-13v11l-8 12-8-12z"/>
      </svg>
      <strong>Maestro <span>HarmonyOS</span></strong></div>
  <nav aria-label="工作区">
    <button data-mode="record" aria-pressed="true">${icon('record',18)}操作录制</button>
    <button data-mode="debug" aria-pressed="false">${icon('debug',18)}运行调试</button>
    <button data-mode="report" aria-pressed="false">${icon('report',18)}执行报告</button>
  </nav>
  <span class="mh-design">${host === 'web' ? '本地工作台' : 'VS Code'}<button id="theme" data-web title="切换深浅外观">深色</button></span>
</header>
<section class="mh-actions" aria-label="工具栏">
  <div class="mh-path">${icon('folder',18)}<b id="projectName">Maestro</b><span id="phase" class="mh-state is-dim">就绪</span></div>
  <div class="mh-tools">
    <div data-on="record" class="mh-tools">
      ${tool('connect','连接设备','phone','mh-primary')}
      ${tool('disconnect','断开连接','phone','','断开')}
      ${tool('refresh','刷新画面','restart','compact','刷新')}
      ${tool('undo','撤销最后一条录制步骤，设备状态保持不变','undo','compact','撤销')}
      <span class="mh-sep"></span>${tool('save','保存 YAML','file')}
      ${tool('replay','回放流程','play','', '回放')}
    </div>
    <div data-on="debug" class="mh-tools">
      <div id="startTools" class="mh-tools">
        ${tool('runFile',host === 'web' ? '运行所选 Flow' : '运行 YAML 或套件','play','', '运行')}
        ${tool('debugFile','启动调试','debug','mh-primary')}
      </div>
      <div id="debugTools" class="mh-tools" hidden>
        ${tool('resume','继续','play','mh-primary')}
        ${tool('pause','暂停','pause','mh-primary')}
        ${tool('next','单步跳过','over','compact','跳过')}
        ${tool('stepIn','单步进入','into','compact','进入')}
        ${tool('stepOut','单步跳出','out','compact','跳出')}
      </div>
      <label class="mh-row" title="显示最近一帧，预览需要额外采集画面"><input id="runPreview" type="checkbox">预览</label>
    </div>
    <div data-on="report debug" class="mh-tools">
      ${tool('rerun','重跑','restart','compact')}
      ${tool('exportEvidence','导出证据包','report','', '导出报告')}
    </div>
    <div data-on="report" class="mh-tools">
      <button id="listTraces">历史回看</button>
      <button id="closeTrace" class="mh-primary" hidden>退出回看</button>
      <button id="history" data-vscode>历史失败与复测</button>
      <button id="runEvidence" hidden>查看失败证据</button>
      <button id="runArtifacts" data-vscode>打开本轮产物</button>
    </div>
    <label id="stepTraceOption" class="mh-row" title="额外保存操作前后的画面和控件树，耗时会增加，可能包含敏感数据。最多 100 个可见步骤。">
      <input id="stepTrace" type="checkbox" autocomplete="off" aria-describedby="traceWarning">完整 Trace
    </label>
    ${tool('stop','停止任务','stop','mh-stop','停止')}
  </div>
</section>
<section id="webBar" class="mh-tools web-bar" data-web aria-label="本地项目" data-on="record debug">
  <label>设备 <select id="devices" aria-label="选择设备"></select></label>
  <button id="listDevices" title="刷新设备列表">${icon('restart',14)}刷新设备</button>
  <div class="mh-row" data-on="record">
    <input id="bundle" aria-label="应用包名" placeholder="应用 bundle 名称" maxlength="200">
    <input id="ability" aria-label="启动 Ability" placeholder="Ability（自动查找）" maxlength="200">
  </div>
  <div class="mh-row" data-on="debug">
    <label>入口 <select id="files" aria-label="选择 Flow"></select></label>
    <button id="listFiles">刷新文件</button>
    <button id="browserCheck">检查语法</button>
  </div>
</section>
<div class="mh-switch" role="group" aria-label="切换工作面板">
  <button data-pane="screen">${icon('phone')}画面</button>
  <button data-pane="editor">${icon('file')}步骤</button>
  <button data-pane="info">${icon('list')}详情</button>
</div>
<section class="mh-row" id="archiveBar" hidden aria-label="本地历史记录">
  <label for="archiveNames">最近 100 次回放</label>
  <select id="archiveNames"></select><button id="openTrace">只读打开</button><button id="hideTraces">收起</button>
</section>
<div id="traceWarning" role="status" hidden>本机将保存操作前后的截图和控件树，可能含敏感数据。最多额外采集 100 步，会延长回放时间。</div>
<div id="notice" role="alert" hidden><span id="noticeText"></span><button id="closeNotice" aria-label="收起提示">×</button></div>
<div class="mh-layout" data-pane="screen">
<section class="mh-preview" aria-label="设备">
  <div class="mh-heading"><span class="mh-row">${icon('phone')}<span id="screenLabel">设备画面</span></span>
    <small class="mh-row"><i id="online" class="mh-signal" hidden></i><span id="deviceLabel">未连接</span></small>
  </div>
  <div class="mh-board">
    <div id="empty"><div class="outline">${icon('phone',49)}</div><b id="emptyTitle">连接设备后显示画面</b><p id="emptyHint">在截图或控件树里选择目标，执行操作生成 YAML。</p></div>
    <div id="imageWrap" class="mh-deviceShell" hidden>
      <div class="mh-display">
        <img id="screen" class="mh-photo" alt="当前鸿蒙设备截图" draggable="false" hidden>
        <div class="mh-bound" id="highlight" hidden><span id="targetLabel"></span></div><div id="point" hidden></div>
      </div>
    </div>
    <div id="frameWrap" class="mh-deviceShell" hidden><div class="mh-display"><img class="mh-photo" id="runFrame" alt="最近一次运行截图" hidden></div></div>
    <div id="evidenceWrap" class="mh-deviceShell" hidden><div class="mh-display"><img class="mh-photo" id="stepFrame" alt="步骤截图"><span id="traceBound" class="mh-bound" hidden></span></div></div>
    <p id="runPreviewStatus" hidden></p>
    <div class="mh-resolution">${icon('chip',14)}<span id="dimensions"></span><span id="layoutBackend" hidden></span></div>
  </div>
  <div class="mh-row device-tools" data-on="record">${tool('launch','启动应用','play')}${tool('back','返回','undo')}</div>
  <div id="photoOptions" data-on="report" class="mh-row"></div>
</section>
<section class="mh-editor" aria-label="用例与执行信息">
  <div class="mh-file" data-on="record">
    <span class="mh-tab">${icon('file')}<span id="recordName">录制草稿</span></span>
    <small>标准 YAML</small><button id="clear">新建流程</button>
  </div>
  <div id="sourceTabs" class="mh-file" data-on="debug"></div>
  <div id="reportFile" class="mh-heading" data-on="report"></div>
  <div data-on="report" class="report-scroll">
    <div class="mh-row mh-navigate" id="traceNav" hidden>
      <button id="stepPrev" aria-label="上一步">上一步</button><button id="stepNext" aria-label="下一步">下一步</button>
      <input id="findStep" type="search" placeholder="按命令或文件查找" aria-label="按命令或文件查找">
      <select id="onlyState" aria-label="按状态筛选"><option value="">全部</option><option>失败</option><option>通过</option><option>跳过</option><option>已中断</option></select>
      <small id="traceCount"></small>
    </div>
    <section id="layoutReview" hidden aria-label="操作前后控件树">
      <div class="mh-row mh-heading">
        <strong id="layoutPhase">控件树</strong><span id="layoutFacts"></span>
        <button id="treeToggle" aria-expanded="true" aria-controls="layoutNodes">收起</button>
      </div>
      <div id="layoutNodes">
        <div class="mh-row">
          <input type="search" id="findLayout" placeholder="控件 ID、容器或类型" aria-label="按控件 ID、容器或类型查找">
          <label><input type="checkbox" id="changesOnly"> 只看变化</label>
        </div>
        <div id="layoutRows" class="mh-tree" role="group" aria-label="选择控件并在左侧截图中查看位置"></div>
        <p id="layoutNote" role="status"></p>
      </div>
    </section>
    <section id="failureScene" class="mh-scene" aria-label="只读失败现场" hidden>
      <div class="mh-row"><strong>失败现场 · 只读</strong><button id="closeScene">返回步骤列表</button></div>
      <p id="sceneSummary"></p>
      <div id="sceneFrames"></div>
      <ol id="sceneFacts"></ol>
    </section>
    <div id="reportSteps" class="mh-report" aria-label="步骤耗时"></div>
    <div class="mh-row" id="stepPages" hidden>
      <button id="pageBack">上一页</button><span id="pageIndex"></span><button id="pageNext">下一页</button>
    </div>
    ${band('file','对应源码','<small id="sourceLine"></small>')}
    <div id="reportCode" class="mh-codebox"></div>
    <div id="comparisonImages" class="gallery" role="group" aria-label="视觉断言对比" hidden></div>
    <p id="comparisonNote" hidden></p>
  </div>
  <div data-on="debug record" class="source-scroll">
    <div id="sourceCode" class="mh-codebox" aria-label="Flow 源码"></div>
    <textarea id="yaml" hidden readonly aria-label="录制的 YAML"></textarea>
    <div id="pending" class="mh-pending" hidden><div>待确认的改动</div><code id="hintYaml"></code></div>
  </div>
  <section data-on="record" class="lower">
    ${band('steps','已录步骤','<small id="stepCount">0 步</small>')}
    <div id="recorded" class="mh-step-list"></div>
  </section>
  <section data-on="debug" class="lower">
    ${band('steps','执行顺序','<small id="stepProgress"></small>')}
    <div id="runSteps" class="mh-step-list"></div>
  </section>
</section>
<aside class="mh-inspect" aria-label="当前步骤详情">
  <section data-on="record">
    ${band('cross','控件定位','<small id="matchCount"></small>')}
    <div id="locator" class="mh-read"></div>
    <div id="selection" class="note">尚未选择控件</div>
    <div id="selectorPreview" hidden aria-label="当前控件树中的选择器匹配">
      <ul id="selectorCandidates"></ul><div id="selectorNote" role="status"></div>
      <div class="mh-row"><button id="copySelector" disabled>复制选择器</button>
        <button id="watchSelector" hidden disabled title="保留这条选择器，在后续画面中核对匹配数量和位置">跟踪定位</button></div>
    </div>
    <section id="selectorHealth" hidden aria-label="定位跟踪">
      <header><strong id="healthCount"></strong><button id="stopWatch" type="button">结束跟踪</button></header>
      <div id="healthDetail" role="status"></div>
    </section>
    <div class="mh-row inset" id="selectionTools">
      <button id="tap" class="mh-primary">点击控件</button><button id="assertNode">断言控件可见</button>
      <button id="coordinate">按所选坐标点击</button>
    </div>
    <section id="webContext" hidden><strong id="webTitle"></strong><div id="webDetail" role="status"></div><button id="inspectWeb" hidden>核对网页</button></section>
  </section>
  <section data-on="record" id="assertionHint" aria-label="录制断言建议" hidden>
    ${band('care','建议断言')}
    <div class="mh-hint"><b id="hintTitle">建议检查新页面</b>
      <p id="hintReason" role="status"></p><div class="mh-row"><button id="acceptHint" class="mh-primary">${icon('tick')}加入断言</button><button id="dismissHint">跳过</button></div>
    </div>
  </section>
  <section data-on="record">
    ${band('pointer','录制操作')}
    <details id="tree"><summary>控件树 <span id="nodeCount"></span></summary>
      <input type="search" id="findNode" aria-label="筛选控件" placeholder="按文字、ID 或类型查找"><div id="nodes" role="list"></div>
    </details>
    <details><summary>文字输入与断言</summary>
      <label for="input">输入文字（先点击输入框）</label><textarea id="input" rows="2" maxlength="8192" placeholder="要输入的文字"></textarea>
      <button id="inputAction">输入并记录</button>
      <label for="assertText">可见文字断言</label><input id="assertText" maxlength="8192" placeholder="预期页面文字"><button id="assertTextAction">检查并记录</button>
    </details>
    <details><summary>滑动与截图</summary>
      <div class="mh-row"><select id="direction" aria-label="滑动方向"><option value="UP">向上</option><option value="DOWN">向下</option><option value="LEFT">向左</option><option value="RIGHT">向右</option></select><button id="swipe">滑动</button></div>
      <input id="screenshotName" value="recorded-screen" aria-label="截图名称" title="最多 80 位，以字母或数字开头，可使用字母、数字、下划线和短横线，无需扩展名。" maxlength="80"><button id="screenshot">保存截图步骤</button>
    </details>
    <details data-vscode><summary>真机触摸录制</summary><div class="mh-row"><button id="startTouch">开始录制</button><button id="stopTouch">停止并生成 YAML</button><button id="checkTouchSyntax">检查录制 YAML</button><button id="replayTouch">回放触摸流程</button></div>
      <label><input type="checkbox" id="touchHints"> 将断言建议写成注释</label>
      <label><input type="checkbox" id="groupTouch"> 用 repeat 保留重复次数（与面板同步）</label>
      <p id="touchStatus" role="status"></p>
    </details>
    <details><summary>录制选项</summary>
      <label><input type="checkbox" id="groupRepeated"> 把相邻相同的控件点击或滑动写成 repeat，保留执行次数</label>
      <button id="replayFailure" hidden>查看回放失败</button><button id="artifacts" data-vscode>打开产物</button>
    </details>
  </section>
  <section data-on="debug">
    ${band('stack','调用栈','<small id="stackCount"></small>')}
    <div class="mh-stack" id="stack"></div>
  </section>
  <section data-on="debug">
    ${band('watch','监视变量','<small>只读</small>')}
    <div class="mh-read" id="variables"></div>
  </section>
  <section data-on="debug">
    ${band('cross','当前目标')}
    <div class="mh-read" id="debugTarget"></div><ul id="runFlows" hidden></ul>
    <details data-vscode><summary>运行工具</summary>
      <button id="runFileWithHap">准备 HAP 后运行</button><button id="checkSyntax">检查 Flow 语法</button>
    </details>
  </section>
  <section data-on="report">
    ${band('steps','步骤详情','<small id="reportCount"></small>')}
    <div id="stepDetails" class="mh-read"></div>
    <div id="stepEvidence" hidden aria-labelledby="evidenceHeading">
      <div id="failureEntry" class="mh-hint" hidden>
        <button id="reviewFailure" aria-controls="failureScene" aria-expanded="false">查看失败现场</button>
        <button id="debugFailure" class="mh-primary" aria-controls="failureConfirm" aria-expanded="false">调试到失败步骤</button>
        <p id="failureBlocked" hidden></p>
        <div id="failureConfirm" hidden><p id="failurePrompt"></p>
          <div class="mh-row"><button id="confirmFailure" class="mh-primary" aria-describedby="failurePrompt">确认调试</button>
          <button id="cancelFailure">取消</button></div>
        </div>
      </div>
      <div class="mh-hint" id="diagnosis"><b id="evidenceHeading">步骤证据</b><p id="evidenceReason"></p>
      <p id="evidenceTiming" hidden></p>
      <ul id="evidenceWaits" hidden></ul><ul id="evidenceFaults" aria-label="系统故障" hidden></ul>
      <ul id="evidenceTransport" aria-label="设备操作与取树" hidden></ul></div>
      <details id="logBox" hidden><summary>运行日志</summary><pre id="evidenceLog" aria-label="日志末尾摘要"></pre></details>
      <div class="mh-row inset" id="evidenceLinks" data-vscode></div>
    </div>
  </section>
  <section data-on="report">
    ${band('shield','会话清理')}<div class="mh-read" id="cleanup"></div>
    <details data-vscode><summary>视觉基准</summary><button id="saveBaseline">将 PNG 另存为视觉基准</button><button id="calibrate">校准视觉断言阈值</button></details>
  </section>
</aside></div>
<footer class="mh-footer">
  <span id="status" role="status" aria-live="polite" data-on="record">连接设备后开始录制。</span>
  <span id="runStatus" role="status" data-on="debug report">尚未运行</span>
  <span data-on="debug report" id="runReason" hidden></span>
  <span id="position"></span>
</footer>
<dialog id="draftDialog" data-web><form method="dialog" id="draftForm"><h2 id="draftTitle">保存 YAML</h2>
  <p id="draftPrompt"></p><input aria-label="文件名" id="draftFile" autocomplete="off" maxlength="90">
  <div class="mh-tools"><button type="button" id="cancelDraft">取消</button><button id="confirmDraft" type="submit" class="mh-primary">确定</button></div>
</form></dialog>
</main>
${scripts.map(name => `<script nonce="${nonce}" src="${asset(name)}"></script>`).join('\n')}
</body></html>`;
}
