// Both shells receive the same presentation messages. Source, filenames and device text are untrusted.
window.createWorkbench = function createWorkbench(send, hostControls) {
  'use strict';
  const byId = id => document.getElementById(id);
  const root = byId('mh-workbench');
  const layouts = window.createTraceReview();
  const layout = root.querySelector('.mh-layout');
  const narrow = () => root.clientWidth <= 565;
  const node = (tag, cls = '', text = '') => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text !== '') item.textContent = text;
    return item;
  };
  const btn = (cls, handler, label) => {
    const button = node('button', cls);
    button.type = 'button';
    button.addEventListener('click', handler);
    if (label) button.setAttribute('aria-label', label);
    return button;
  };
  const symbol = (kind, label = '') => {
    const shape = { pass: 'M8 12l3 3 5-6', fail: 'M9 9l6 6m0-6-6 6', current: 'M9 12h6m-3-3 3 3-3 3' }[kind] || '';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [key, value] of Object.entries({ viewBox:'0 0 24 24', width:16, height:16, fill:'none',
      stroke:'currentColor', 'stroke-width':1.8, 'stroke-linecap':'round', 'stroke-linejoin':'round' })) svg.setAttribute(key, value);
    svg.setAttribute('class', kind);
    if (label) { svg.setAttribute('aria-label',label); svg.setAttribute('role','img'); }
    else svg.setAttribute('aria-hidden','true');
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0' + shape);
    svg.append(line);
    return svg;
  };
  const text = (id, value) => { byId(id).textContent = value ?? ''; };
  const disabled = (id, when) => { byId(id).disabled = !!when; };
  const show = (id, visible) => { byId(id).hidden = !visible; };
  const info = label => node('div', 'mh-meta', label);
  const seconds = ms => Number.isFinite(ms) ? (ms / 1000).toFixed(2) + ' s' : '—';
  const fields = (id, rows) => {
    byId(id).replaceChildren(...rows.filter(([,v]) => v !== undefined && v !== '').map(([key, value, cls]) => {
      const entry = node('div');
      entry.append(node('small','',key), node('code',cls,String(value)));
      return entry;
    }));
  };
  const command = value => (value || '').replace(/Command$/, '').replace(/^./, ch => ch.toLowerCase());
  const names = { launchApp:'启动应用', assertVisible:'检查控件可见', assertNotVisible:'检查控件消失', assertCondition:'检查断言',
    tapOn:'点击控件', tapOnElement:'点击控件', tapOnPoint:'点击坐标', runFlow:'进入子流程', takeScreenshot:'保存截图',
    extendedWaitUntil:'等待条件', inputText:'输入文字', swipe:'滑动', scroll:'滚动', back:'返回', evalScript:'执行表达式',
    waitForAnimationToEnd:'等待动画结束', pressKey:'按键', eraseText:'清空文字' };
  const actionName = name => names[command(name)] || command(name);
  const on = (id, fn) => byId(id).addEventListener('click',fn);
  let state = {};
  let mode = 'record';
  let source, evidence, selected, stepId, requested, lastKey, lastList, lastRecorded;
  let runId, wasActive, wasConnected, previousHint, changing;
  const panes = root.querySelectorAll('.mh-switch button');
  function pane(next) {
    layout.dataset.pane = next;
    for (const button of panes) button.setAttribute('aria-pressed', String(button.dataset.pane === next));
  }
  function switchTo(next, automatic = false) {
    if (next !== 'report' && reviewing) closeReview();
    mode = root.dataset.mode = next;
    for (const button of root.querySelectorAll('nav button')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    pane(mode === 'record' ? 'screen' : 'editor');
    lastKey = lastList = undefined;
    if (!automatic) display();
  }
  for (const button of root.querySelectorAll('nav button')) button.addEventListener('click', () => switchTo(button.dataset.mode));
  for (const button of panes) button.addEventListener('click', () => pane(button.dataset.pane));
  on('closeNotice', () => show('notice',false));
  on('listTraces', () => send('listTraces'));
  on('hideTraces', () => show('archiveBar',false));
  on('openTrace', () => {
    const name = byId('archiveNames').value;
    if (name && !state.busy) send('openTrace',{ name });
  });
  on('closeTrace', () => send('closeTrace'));
  on('undo', () => send('undo'));
  on('debugFile', () => send('debugFile'));
  let confirmStep, reviewing, evidenceRevision = 0;
  function sceneOpen() {
    return !!reviewing && mode === 'report' && !state.busy && !state.run?.active &&
      reviewing.id === state.run?.id && reviewing === evidence && reviewing.stepId === stepId;
  }
  function closeReview() {
    reviewing = undefined;
    show('failureScene',false);
    show('reportSteps',true);
    byId('layoutReview').hidden = !evidence?.layout;
    show('traceNav',executionSteps().length > 0);
    show('stepPages',matching().length > pageSize);
    byId('sceneFrames').replaceChildren();
    byId('sceneFacts').replaceChildren();
    text('sceneSummary','');
    byId('reviewFailure').setAttribute('aria-expanded','false');
  }
  function reviewToggle() {
    const current = state.run;
    if (sceneOpen()) {
      closeReview();
      failureAction();
      byId('reviewFailure').focus();
      return;
    }
    if (!current || current.active || state.busy || !evidence?.scene || current.id !== evidence.id ||
        stepId !== current.failure || evidence.stepId !== stepId) return;
    reviewing = evidence;
    failureAction();
    renderScene(evidence);
    pane('editor');
    byId('closeScene').focus();
    byId('failureScene').parentElement.scrollTop = 0;
  }
  on('reviewFailure',reviewToggle);
  on('closeScene',reviewToggle);

  // Read the verified report already on this page. No session or device action is sent.
  function renderScene(data) {
    const { previous, failed, field, timeoutMs } = data.scene;
    const frame = (title, sample, src) => {
      const card = node('figure');
      card.append(node('figcaption','',title));
      if (src && sample?.shotAt !== undefined) {
        const image = node('img');
        image.src = src;
        image.alt = title + '截图';
        card.append(image);
      } else card.append(node('div','mh-missing',sample?.unverified?'附件未通过核验':'没有这张截图'));
      const clock = time => new Date(time).toISOString().slice(11,23)+' UTC';
      if (src && sample?.shotAt !== undefined) card.append(node('small','','截图 '+clock(sample.shotAt)));
      const tree = sample?.layout;
      if (tree) {
        card.append(node('small','','布局 '+clock(sample.layoutAt)));
        card.append(node('p','',tree.width+' × '+tree.height+' · '+tree.nodes+' 个节点'));
        if (tree.matches !== undefined) card.append(node('b','','匹配 '+tree.matches+' 项'));
        if (tree.area) card.append(node('code','','选区 ['+tree.area.slice(0,2)+']['+tree.area.slice(2)+']'));
        if (tree.keyboard) card.append(node('small','','布局中有键盘节点'));
      } else card.append(node('small','','无可核验布局'));
      return card;
    };
    const prior = previous?.sequence === failed.sequence ? '本步执行前' :
      previous ? '较早的步骤 · 序号 '+previous.sequence : '执行前';
    const image = data.images?.find(item => item.label === '步骤截图（失败时）');
    byId('sceneFrames').replaceChildren(frame(prior,previous,previous?.image),frame('失败时',failed,image?.image));
    const facts = [];
    if (data.reason) facts.push('失败信息　' + data.reason);
    if (previous?.shotAt !== undefined && failed.shotAt !== undefined && image) {
      facts.push('两张截图相差 '+seconds(failed.shotAt - previous.shotAt)+'，期间可能还有其他动作。');
    }
    const a = previous?.layout?.matches, b = failed.layout?.matches;
    if (field && (a !== undefined || b !== undefined)) {
      const criterion = field === 'text' ? '文字' : '控件 ID';
      facts.push((a !== undefined && b !== undefined ? '匹配项从 '+a+' 个变为 '+b+' 个。' : '')+
        '按本步'+criterion+'在保存的布局中离线核对，实际查找以运行日志为准。');
    } else if (previous?.layout || failed.layout) {
      facts.push('当前选择器无法在已有布局中可靠复核，未计算匹配数量。');
    }
    for (const wait of data.elementWaits || []) {
      facts.push('等待目标'+(wait.condition === 'visible'?'出现':'消失')+' '+wait.elapsedMs+' ms'+
        (wait.satisfied?'，条件已满足。':'，条件未满足。')+
        (timeoutMs !== undefined ? 'YAML 设置 '+timeoutMs+' ms，' : '')+'查询开始时的预算为 '+wait.budgetMs+' ms。');
      if (timeoutMs > wait.budgetMs) facts.push('Maestro 按距上次交互的耗时扣减等待预算。');
      if (wait.elapsedMs > wait.budgetMs) facts.push('预算用尽时，已经开始的查询仍可能需要时间才能返回。');
    }
    if (previous?.unverified || failed.unverified) facts.push('部分附件缺失、归属不明或校验失败，已省略。');
    if (data.transportNotes?.length) facts.push(...data.transportNotes);
    byId('sceneFacts').replaceChildren(...facts.map(fact => node('li','',fact)));
    text('sceneSummary',[data.stepLabel, data.file, data.code ? '第 '+data.code.line+' 行' : '',
      Number.isFinite(data.elapsedMs) ? seconds(data.elapsedMs) : ''].filter(Boolean).join(' · ')+'。仅查看本次执行记录，不会重放。');
    show('failureScene',true);
    show('reportSteps',false);
    show('layoutReview',false);
    show('traceNav',false);
    show('stepPages',false);
    byId('reviewFailure').setAttribute('aria-expanded','true');
  }
  function failureAction(expand = false) {
    const run = state.run;
    const completed = !!evidence?.completedTarget && run?.status === '通过' && !run.archived;
    const target = (run?.failure === stepId || completed) && run?.id === evidence?.id && evidence?.stepId === stepId && evidence?.failureDebug;
    text('debugFailure',completed ? '调试到所选步骤' : '调试到失败步骤');
    const open = sceneOpen();
    const enabled = !open && target?.line && run?.release && !state.busy && !run.active;
    confirmStep = enabled && expand ? { runId:run.id, stepId, completed } : undefined;
    show('failureEntry',!!target);
    show('reviewFailure',!!target && !!evidence?.scene);
    text('reviewFailure',open ? '返回步骤列表' : '查看失败现场');
    disabled('reviewFailure',state.busy || run?.active);
    show('debugFailure',!open && !!target?.line);
    disabled('debugFailure',!enabled);
    byId('debugFailure').setAttribute('aria-expanded',String(!!confirmStep));
    show('failureBlocked',!!target?.reason);
    text('failureBlocked',target?.reason || '');
    show('failureConfirm',!!confirmStep);
    if (confirmStep) text('failurePrompt','将在 '+run.device+' 从 '+target.entry+' 重新执行，之前的点击与输入都会重做。目标是在 '+
      evidence.file+' 第 '+target.line+' 行执行前暂停。');
  }
  on('debugFailure', () => { failureAction(!confirmStep); if (confirmStep) byId('confirmFailure').focus(); });
  on('cancelFailure', () => { failureAction(); byId('debugFailure').focus(); });
  on('confirmFailure', () => {
    if (!confirmStep || confirmStep.stepId !== stepId || confirmStep.runId !== state.run?.id || state.busy) return;
    const target = confirmStep;
    failureAction();
    disabled('debugFailure',true);
    send(target.completed ? 'debugStep' : 'debugFailure',{runId:target.runId,stepId:target.stepId,confirmed:true});
  });
  for (const id of ['resume','next','stepIn','stepOut','pause']) on(id, () => {
    const run = state.run;
    if (!run?.active || !run.debug || changing || (id !== 'pause' && !run.pause)) return;
    changing = true;
    toolbar();
    send('debugControl',{ runId:run.id, seq:run.pause?.seq, action:id === 'resume' ? 'continue' : id });
  });
  const board = root.querySelector('.mh-board');
  const fit = () => {
    if (board.clientHeight) board.style.setProperty('--frame-height', Math.max(90,board.clientHeight-72) + 'px');
  };
  new ResizeObserver(fit).observe(board);
  for (const id of ['screen','runFrame','stepFrame']) byId(id).addEventListener('load', () => {
    const image = byId(id);
    image.closest('.mh-deviceShell').classList.toggle('landscape',image.naturalWidth > image.naturalHeight);
    if ((id === 'stepFrame' && mode === 'report') || (id === 'runFrame' && mode === 'debug')) resolution();
  });
  function resolution() {
    const r = state.run;
    const image = byId(mode === 'report' ? 'stepFrame' : 'runFrame');
    const size = image.hasAttribute('src') && image.complete && image.naturalWidth ? image.naturalWidth+' × '+image.naturalHeight : '';
    const snap = state.snapshot;
    const channel = mode === 'record' ? snap?.layout : undefined;
    const transport = byId('layoutBackend');
    transport.hidden = !channel;
    if (channel) {
      const labels = { rpc: 'RPC', 'hdc-inline': 'HDC 直传', 'hdc-file': 'HDC 文件' };
      const fallback = {
        listener_missing: '未启动 RPC', listener_unknown: '未确认监听', automatic_rpc_disabled: 'RPC 已禁用',
        explicit_forward_unavailable: '转发不可用', emulator_lease_unverified: '未确认模拟器会话',
        session_ownership_unavailable: '未确认会话归属', forward_unverified: '未确认转发',
        rpc_missing_accessibility: 'RPC 缺少无障碍字段', rpc_budget_too_small: '剩余时间不足',
      }[channel.reason] || (channel.reason.startsWith('rpc_read_failed_') ? 'RPC 读取失败' : 'RPC 不可用');
      const note = channel.backend === 'rpc' ? '' : ' · ' + fallback;
      transport.textContent = labels[channel.backend] + note;
      transport.title = '本次控件树 · ' + channel.reason;
    }
    byId('dimensions').parentElement.hidden = mode !== 'record' && !size;
    text('dimensions',mode === 'record' ? (snap ? snap.width+' × '+snap.height : '等待画面') :
      mode === 'debug' && r?.frameTime && r.preview && r.frame ? '最近一帧 · '+new Date(r.frameTime).toLocaleTimeString() : size);
  }
  function toolbar() {
    const r = state.run, draft = mode === 'record';
    const connected = draft && state.connected;
    const busy = state.busy, touch = state.touch?.active;
    const current = state.preparing || (draft ? connected || touch ? '录制中' : state.stepCount ? '已断开' : '未连接' :
      r?.pause ? ({breakpoint:'断点暂停',entry:'入口暂停',step:'单步暂停',pause:'已暂停'})[r.pause.reason] :
      r?.notStarted ? '未占用设备' : r?.status || '尚未运行');
    const badge = byId('phase');
    const ok = current === '通过' && r.release;
    badge.textContent = current;
    badge.className = 'mh-state ' + (ok ? 'is-ok' :
      current === '失败' || current === '结果未确认' || current === '录制中' ? 'is-bad' :
      ['尚未运行','未连接','已断开','已停止'].includes(current) ? 'is-dim' : '');
    const project = state.project || state.appId || 'Maestro';
    text('projectName',r?.archived ? '只读回看 · '+r.date.replace('T',' ').replace(/(\d\d)-(\d\d)-(\d\d)$/,'$1:$2:$3')+' UTC' : project); byId('projectName').title = state.appId || project;
    text('deviceLabel',draft ? state.device || '未连接' : r?.device || '未选择');
    show('webBar', !r?.active && !connected);
    show('online',connected || !draft && r?.active);
    show('connect',!connected); show('disconnect',connected); show('refresh',connected);
    show('undo',state.stepCount); disabled('undo',busy || !state.stepCount);
    show('startTools',!r?.active); disabled('debugFile',busy);
    show('debugTools',r?.active && r.debug);
    show('resume',r?.pause); show('pause',!r?.pause);
    for (const id of ['resume','next','stepIn','stepOut','pause']) {
      disabled(id, changing || !r?.active || r.status === '正在停止' || id !== 'pause' && !r.pause ||
        id === 'stepOut' && r.pause?.frames.length < 2);
    }
    show('stop',(!state.exportingEvidence && busy) || r?.active || touch);
    root.dataset.archive = String(!!r?.archived);
    for (const button of root.querySelectorAll('nav button')) button.disabled = !!r?.archived && button.dataset.mode !== 'report';
    show('closeTrace',!!r?.archived);
    if (mode !== 'report' || busy) show('archiveBar',false);
    show('rerun',r && !r.active && !r.archived);
    show('imageWrap',draft && state.snapshot);
    show('frameWrap',mode === 'debug' && r?.preview && r.frame);
    show('evidenceWrap',mode === 'report' && byId('stepFrame').hasAttribute('src'));
    show('empty',draft && !state.snapshot);
    text('screenLabel',mode === 'report' ? '步骤截图' : '设备画面');
    show('runPreviewStatus',!draft && byId('frameWrap').hidden && byId('evidenceWrap').hidden);
    text('runPreviewStatus',mode === 'report' ? (requested ? '正在核对步骤证据…' : '此步骤暂无可用截图') :
      !r ? '选择 Flow 后运行或调试。' : !r.preview ? '运行时打开预览可查看设备画面。' :
      r.active ? '等待下一帧画面…' : '本次运行没有预览帧。');
    const f = r?.pause?.frames[0];
    text('position', draft ? state.appId : f ? f.file+' · 第 '+f.line+' 行' :
      r ? r.name : '');
    resolution();
    // Changing tabs also repaints the toolbar. Re-apply the local file and device selection guards.
    hostControls?.();
  }
  function yamlTokens(value, target) {
    const match = /^(\s*(?:- )?)([a-zA-Z][\w.-]*)(:?)(.*)$/.exec(value);
    if (!match) { target.textContent = value; return; }
    const [,prefix,key,colon,rest] = match;
    target.append(prefix,node('span',prefix.includes('-')?'yc':'yk',key),colon,node('span','yv',rest));
  }
  function paintCode(target, code, cls, bindings) {
    target.replaceChildren();
    if (!code) return;
    const frag = document.createDocumentFragment();
    let current;
    code.lines.forEach((value,i) => {
      const line = code.first + i;
      const active = line === code.line;
      const row = node('div','mh-line'+(active?' '+cls:''));
      const marked = bindings?.breakpoints?.includes(line);
      const gutter = bindings?.locations?.includes(line) ?
        btn('mh-bp', () => send('breakpoint',{ runId:bindings.id, seq:bindings.seq, index:bindings.index, line }),
          (marked?'移除':'设置')+'第 '+line+' 行断点') : node('span','mh-bp');
      if (marked) gutter.append(node('span','mh-point'));
      else if (active) gutter.textContent = '→';
      const field = node('code');
      yamlTokens(value,field);
      row.append(gutter,node('span','mh-ln',line),field);
      if (active) { current = row; if (marked) row.append(node('span','mh-arrow','→')); }
      frag.append(row);
    });
    target.append(frag);
    if (current) current.scrollIntoView({block:'nearest'});
  }
  function draftCode() {
    const yaml = byId('yaml').value;
    if (lastRecorded === yaml && lastKey === 'draft') return;
    lastKey = 'draft'; lastRecorded = yaml;
    const lines = yaml.trimEnd().split('\n');
    const commands = lines.flatMap((value,i) => {
      const m = /^-\s+([a-zA-Z]+)\b/.exec(value);
      return m ? [{line:i+1, command:m[1]}] : [];
    });
    const current = commands.at(-1)?.line || 0;
    const showLine = line => {
      const first = Math.max(1,line-130);
      paintCode(byId('sourceCode'),{ first,line,lines:lines.slice(first-1,first+215) },'is-focus');
    };
    const list = byId('recorded');
    list.replaceChildren();
    if (!commands.length) {
      byId('sourceCode').replaceChildren(info('在设备画面中选择控件，执行成功后会在这里生成标准 Maestro YAML。'));
      list.append(info('暂无录制步骤'));
    } else {
      showLine(current);
      for (const item of commands.slice(-200)) {
        const button = btn('mh-step',() => showLine(item.line));
        button.append(symbol('pass'),node('span','',actionName(item.command)),node('small','',item.command));
        list.append(button);
      }
      list.scrollTop = list.scrollHeight;
    }
  }
  function changeSource(index) {
    const r = state.run;
    if (r?.pause?.frames[index]) send('debugSource',{ runId:r.id, seq:r.pause.seq, index });
  }
  function executionSteps() {
    return state.run?.progress.steps || [];
  }
  function debugView() {
    const r = state.run, pause = r?.pause, active = r?.progress.current;
    const valid = source && source.id === r?.id && (pause ? source.seq === pause.seq :
      active && !source.seq && source.step === active.id) ? source : undefined;
    const index = valid?.index ?? 0;
    const frames = pause?.frames || [];
    const frame = frames[index];
    const key = JSON.stringify([r?.id,pause?.seq,active?.id,valid?.index,valid?.breakpoints,!!valid?.code,r?.active]);
    if (key !== lastKey) {
      lastKey = key;
      const tabs = byId('sourceTabs'), stack = byId('stack'), code = byId('sourceCode');
      tabs.replaceChildren(); stack.replaceChildren();
      text('stackCount',frames.length ? frames.length+' 层' : '');
      if (!frames.length) {
        tabs.append(node('span','mh-tab',valid?.file || r?.name || 'Flow 源码'));
        stack.append(info(r?.active ? '暂停后可查看调用栈。' : '调试开始后可逐步进入子流程。'));
      }
      frames.forEach((f,i) => {
        const tab = btn('',() => changeSource(i));
        tab.textContent = f.file;
        tab.title = f.file + ':' + f.line;
        tab.setAttribute('aria-pressed', String(i === index));
        tabs.prepend(tab);
        const entry = btn('mh-step'+(i === index ? ' is-active':''),() => changeSource(i));
        entry.append(node('span','',i === index?'→':'↳'), node('span','',f.file),node('small','','L'+f.line));
        stack.append(entry);
      });
      tabs.append(node('small','mh-type','YAML'));
      if (valid?.code) paintCode(code,valid.code,'is-current',valid);
      else code.replaceChildren(info(!r ? '选择「启动调试」，在第一条命令执行前停住。点击命令左侧空白处可设置断点。' :
        !r.active ? '本次执行已结束，在执行报告中选择步骤查看对应源码。' :
        valid ? '无法核对当前源码，已暂停展示。' :
        pause || active ? '正在核对源码…' : '正在等待下一条命令…'));
      const vars = Object.entries(pause?.variables || {});
      fields('variables',vars.map(([name,value]) => [name, value === '[redacted]' ? '••••••' : value ?? '未定义或非标量',
        value === '[redacted]' ? 'mh-quiet':'mh-string']));
      if (!vars.length) byId('variables').append(node('div','muted',pause ? '本次未配置监视变量。' : '暂停时显示只读变量。'));
      const current = valid?.code;
      const fragment = current?.lines.slice(current.line-current.first,current.line-current.first+5) || [];
      const content = [];
      for (const value of fragment) {
        if (content.length && /^\s*-\s+/.test(value)) break;
        content.push(value);
      }
      const match = content.join('\n').match(/^\s*(id|text|point|direction):\s*(.+)$/m);
      const cmd = frame?.command || active?.command;
      fields('debugTarget',[
        ['命令',cmd && command(cmd)],['位置',frame ? frame.file+':'+frame.line : valid?.file],
        ['定位表达式',match && match[0].trim() || ''],['状态',frame ? index === 0 ? '执行前暂停' : '父流程' : active?.state || r?.status || '未启动'],
      ]);
    }
    const steps = executionSteps();
    const signature = JSON.stringify([r?.id,r?.active,steps,frames,r?.progress.flows]);
    if (signature === lastList) return;
    lastList = signature;
    const flowList = byId('runFlows');
    flowList.hidden = !r || r.progress.flows.length <= 1;
    flowList.replaceChildren(...(r?.progress.flows || []).map(f => node('li','',f.name+' · '+f.state)));
    const list = byId('runSteps');
    const rows = steps.map(step => {
      const stepButton = btn('mh-step'+(step.state === '失败' ? ' is-bad' : step.state === '运行中' ? ' is-current' : ''),
        () => send('runStep',{runId:r.id, id:step.id}));
      stepButton.disabled = (!step.source && step.state !== '失败') || (r.active && document.documentElement.dataset.host === 'web');
      stepButton.title = step.command+' · '+step.state+(stepButton.disabled ? ' · 运行结束后查看证据' : '');
      stepButton.append(symbol(step.state === '通过'?'pass':step.state === '失败'?'fail':'current',step.state),
        node('span','',(step.depth ? '↳ ' : '')+actionName(step.command)+(step.tryNo ? ' · 尝试 '+step.tryNo : '')),
        node('small','',step.child || step.source || step.state));
      return stepButton;
    });
    if (pause) {
      const next = node('div','mh-step is-current');
      next.append(symbol('current','暂停'),node('span','',actionName(frames[0].command)),node('small','',frames[0].file+':'+frames[0].line));
      rows.push(next);
    }
    text('stepProgress',rows.length ? (r?.progress.recent ? '最近 ' : '')+ rows.length + ' 项' : '');
    list.replaceChildren(...(rows.length ? rows : [info('等待 Flow 执行')]));
    list.scrollTop = list.scrollHeight;
  }
  const pageSize = 40;
  let page = 0, shownStep, shownFrame;
  const findStep = byId('findStep'), onlyState = byId('onlyState');
  function resetFilters() {
    page = 0;
    findStep.value = onlyState.value = '';
    layouts.clear();
    shownStep = shownFrame = undefined;
  }
  function matching() {
    const pattern = findStep.value.toLowerCase().trim();
    return executionSteps().filter(step => (!onlyState.value || step.state === onlyState.value) &&
      (!pattern || [step.command,actionName(step.command),step.source,step.child].join(' ').toLowerCase().includes(pattern)));
  }
  function filtered() {
    page = 0;
    lastList = undefined;
    display();
  }
  findStep.addEventListener('input',filtered);
  onlyState.addEventListener('change',filtered);
  function navigate(direction) {
    const steps = matching();
    const index = steps.findIndex(s => s.id === stepId);
    const next = steps[index === -1 ? (direction < 0 ? steps.length-1 : 0) : index+direction];
    if (next) { loadDetail(next); display(); }
  }
  on('stepPrev',()=>navigate(-1));
  on('stepNext',()=>navigate(1));
  on('pageBack',()=>{ page--; lastList = undefined; display(); });
  on('pageNext',()=>{ page++; lastList = undefined; display(); });
  function loadDetail(step) {
    if (!step || state.busy || state.run?.active || requested === step.id) return;
    if (reviewing) closeReview();
    evidence = confirmStep = undefined;
    stepId = requested = step.id;
    page = Math.max(0,Math.floor(matching().findIndex(item => item.id === stepId) / pageSize));
    lastList = undefined;
    send('reportStep',{runId:state.run.id, id:stepId});
  }
  function reportView() {
    const r = state.run;
    const steps = executionSteps();
    if (!stepId && steps.length && !r.active && !state.busy) {
      loadDetail(steps.find(item => item.id === r.failure) || steps.findLast(item => item.state === '失败') || steps.at(-1));
    }
    const item = steps.find(s => s.id === stepId);
    const data = evidence?.stepId === stepId ? evidence : undefined;
    if (reviewing && !sceneOpen()) closeReview();
    const key = JSON.stringify([r?.id,r?.status,steps,stepId,requested,data?.request,state.busy]);
    if (lastList === key) return;
    lastList = key;
    const list = byId('reportSteps');
    const filtered = matching();
    const idx = filtered.findIndex(s => s.id === stepId);
    const pages = Math.ceil(filtered.length/pageSize);
    page = Math.max(0,Math.min(pages-1,page));
    text('traceCount',filtered.length+' / '+steps.length);
    text('pageIndex',(page+1)+' / '+pages);
    show('traceNav',steps.length && !r.active && !reviewing);
    show('stepPages',pages > 1 && !reviewing);
    disabled('pageBack',!page);
    disabled('pageNext',page+1 >= pages);
    disabled('stepPrev',!filtered.length || idx === 0 || !!requested || state.busy);
    disabled('stepNext',!filtered.length || idx === filtered.length-1 || !!requested || state.busy);
    const longest = Math.max(1,...steps.map(s => s.elapsedMs || 0));
    const rows = filtered.slice(page*pageSize,(page+1)*pageSize).map(step => {
      const row = btn('mh-step'+(step.state === '失败' ? ' is-bad' : '')+(step.id === stepId?' is-selected':''),() => {
        loadDetail(step); display(); if (narrow()) pane('info');
      });
      row.disabled = state.busy || r.active;
      row.title = (step.source || '')+' · '+ step.state;
      row.setAttribute('aria-pressed',String(step.id === stepId));
      const chart = node('span','mh-cost');
      const bar = node('i');
      bar.style.width = (100 * (step.elapsedMs || 0) / longest)+'%';
      if (step.elapsedMs !== undefined) chart.append(bar);
      row.append(symbol(step.state === '通过'?'pass':step.state === '失败'?'fail':'current',step.state),
        node('span','',(step.depth ? '↳ ' : '')+actionName(step.command)+(step.tryNo ? ' · 尝试 '+step.tryNo : '')),
        chart,node('small','',seconds(step.elapsedMs)));
      return row;
    });
    list.replaceChildren(...(rows.length ? rows : [info(steps.length ? '没有符合筛选条件的步骤。' : r?.failureReason || '回放或调试结束后，在这里选择步骤查看证据。')]));
    byId('reportFile').replaceChildren(node('span','',item?.source || r?.name || '执行记录'),
      node('small','', steps.length ? (r?.progress.recent ? '最近 ' : '共 ')+steps.length+' 步' : ''));
    text('reportCount',item ? (steps.indexOf(item)+1)+' / '+steps.length : '');
    text('sourceLine',data?.code ? '第 '+data.code.line+' 行' : '');
    const code = byId('reportCode');
    if (data?.code) paintCode(code,data.code,item?.state === '失败'?'is-failed':'is-focus');
    else code.replaceChildren(info(requested?'正在核对完整性…':'暂无对应源码。'));
    const yamlCommand = data?.code?.lines[data.code.line - data.code.first]?.match(/^\s*-\s*([\w-]+)(?:\s*:|\s*$)/)?.[1];
    fields('stepDetails',[
      ['命令',yamlCommand || (item && command(item.command))],['状态',item?.state,item?.state === '失败' ? 'mh-danger' : ''],
      ['文件',item?.source],['行号',data?.code?.line],['耗时',item ? seconds(data?.elapsedMs ?? item.elapsedMs) : ''],
    ]);
    fields('cleanup', r ? [
      ['结果',r.status],['设备',r.active ? '执行中' : r.notStarted ? '未占用' : r.release ? '已释放':'释放未确认',
        r.release && !r.active ? 'mh-ok':r.active || r.notStarted ? '' : 'mh-danger'],
    ] : []);
    show('stepEvidence',!!data);
    failureAction(confirmStep?.stepId === stepId && confirmStep?.runId === r?.id);
    byId('diagnosis').classList.toggle('is-bad',item?.state === '失败');
    const image = byId('stepFrame');
    const options = byId('photoOptions');
    options.replaceChildren();
    const images = data?.images || [];
    if (!images.length) {
      image.removeAttribute('src');
      layouts.present(stepId,data?.layout,undefined);
    }
    else {
      const pick = index => {
        shownStep = stepId;
        shownFrame = index;
        if (image.getAttribute('src') !== images[index].image) image.src = images[index].image;
        image.alt = images[index].label;
        layouts.present(stepId,data?.layout,images[index].side);
        for (const [i,button] of Array.from(options.children).entries()) button.setAttribute('aria-pressed',String(i === index));
      };
      if (images.length > 1) images.forEach((entry,i) => {
        const button = btn('',() => pick(i));
        button.textContent = entry.label;
        options.append(button);
      });
      pick(shownStep === stepId && images[shownFrame] ? shownFrame : images.length - 1);
    }
  }
  function draftView() {
    draftCode();
    const snap = state.snapshot;
    const hint = state.suggestion;
    const hinted = hint && snap?.nodes.find(n => n.nodeId === hint.nodeId);
    const target = selected?.node || hinted;
    const candidate = selected?.candidate;
    const name = target?.text || target?.resourceId || target?.hintText || target?.className || '';
    const marker = byId('highlight');
    const label = byId('targetLabel');
    if (hinted && !selected?.node && !selected?.point) {
      const { left,top,right,bottom } = hinted.bounds;
      const x = Math.max(0,left), y = Math.max(0,top);
      marker.hidden = false;
      marker.style.left = 100*x/snap.width+'%';
      marker.style.top = 100*y/snap.height+'%';
      marker.style.width = 100*Math.max(0,Math.min(right,snap.width)-x)/snap.width+'%';
      marker.style.height = 100*Math.max(0,Math.min(bottom,snap.height)-y)/snap.height+'%';
    }
    label.textContent = target?.resourceId || name;
    label.hidden = !label.textContent;
    marker.classList.toggle('top', !!target && target.bounds.top < snap.height*.07);
    marker.classList.toggle('start', !!target && target.bounds.left < snap.width*.33);
    const way = candidate?.source || (target === hinted && hint?.selectorSource);
    const choices = { 'resource-id':'控件 ID', text:'文字', hintText:'提示', accessibilityText:'无障碍文本' };
    fields('locator',target ? [
      ['定位方式',choices[way] || '待选择'],['控件 ID',target.resourceId],['文字',target.text],
      ['类型',target.className],['匹配数量',candidate ? candidate.count+' 个' : hinted ? '1 个' : '', candidate?.unique || hinted ? 'mh-ok':''],
    ] : []);
    show('selection', !target || !!selected?.node);
    show('selectionTools',!!selected?.node || !!selected?.point);
    show('pending',hint);
    text('hintTitle', hinted ? '检查「'+(hinted.text || hinted.resourceId || hinted.className)+'」' : '检查新页面');
    text('matchCount',candidate ? (candidate.unique ? '唯一匹配' : '需确认') : '');
    text('recordName',state.recordName || '录制草稿');
  }
  function display() {
    if (mode === 'record') draftView();
    else if (mode === 'debug') debugView();
    else reportView();
    toolbar();
    fit();
  }
  function notice(message) {
    text('noticeText', message);
    byId('notice').classList.toggle('is-ok', /^(已保存到|选择器已复制|检查通过)/.test(message));
    show('notice',!!message);
  }
  byId('findNode').addEventListener('input',() => {
    const pattern = byId('findNode').value.toLowerCase().trim();
    for (const button of byId('nodes').children) button.hidden = !(button.title+' '+button.textContent).toLowerCase().includes(pattern);
  });
  pane('screen');
  return {
    update(value) {
      const r = value.run;
      if (r?.pause?.seq !== state.run?.pause?.seq || r?.id !== runId || !r?.active) changing = false;
      state = value;
      if (r?.id !== runId) {
        show('notice',false);
        show('archiveBar',false);
        resetFilters();
        runId = r?.id;
        source = evidence = requested = stepId = lastKey = lastList = undefined;
        if (r) switchTo(r.active?'debug':'report',true);
      }
      if (r && wasActive && !r.active) switchTo('report',true);
      if (!wasConnected && value.connected) switchTo('record',true);
      if (value.suggestion && value.suggestion.snapshotId !== previousHint && mode === 'record' && narrow()) pane('info');
      previousHint = value.suggestion?.snapshotId;
      wasConnected = value.connected;
      wasActive = r?.active;
      if (!value.snapshot || selected?.snapshot !== value.snapshot.snapshotId) {
        selected = undefined;
        byId('findNode').value = '';
      }
      display();
    },
    selection(target,point,candidate,clicked) {
      selected = { node:target, point, candidate, snapshot:state.snapshot?.snapshotId };
      if (mode === 'record') {
        draftView();
        if (clicked && narrow() && (point || target)) pane('info');
      }
    },
    message(message) {
      if (message.type === 'traceOptions') {
        const records = byId('archiveNames');
        records.replaceChildren(...message.names.map(name => {
          const option = node('option','',name.slice(7,26).replace('T',' ').replace(/(\d\d)-(\d\d)-(\d\d)$/,'$1:$2:$3')+' UTC · '+name.slice(-8));
          option.value = name;
          return option;
        }));
        if (records.value && mode === 'report') {
          show('archiveBar',true);
          disabled('openTrace',!!state.busy);
          records.focus();
        } else if (!records.value) notice('当前项目还没有可回看的本地记录。');
      } else if (message.type === 'workbenchSource' && message.id === runId &&
        (message.seq === undefined || message.seq === state.run?.pause?.seq)) {
        source = message; display();
      } else if (message.type === 'notice') {
        changing = false; requested = undefined;
        notice(message.message); toolbar();
      } else if (message.type === 'clearEvidence') {
        if (Number.isSafeInteger(message.request)) {
          if (message.request <= evidenceRevision) return;
          evidenceRevision = message.request;
        }
        if (reviewing) closeReview();
        evidence = requested = stepId = confirmStep = lastList = undefined;
        layouts.clear();
        show('failureEntry',false);
        show('stepEvidence',false);
        show('failureConfirm',false);
        byId('stepFrame').removeAttribute('src');
        byId('photoOptions').replaceChildren();
      } else if (message.type === 'stepEvidence' && message.id === runId) {
        if (requested && requested !== message.stepId) return;
        if (Number.isSafeInteger(message.request)) {
          if (message.request <= evidenceRevision) return;
          evidenceRevision = message.request;
        }
        evidence = message; requested = undefined; stepId = message.stepId;
        if (mode !== 'report') switchTo('report',true);
        lastList = undefined; display();
      }
    },
  };
};
