(() => {
  'use strict';
  const host = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : window.createLocalTransport();
  const element = id => document.getElementById(id);
  let state = { connected: false, busy: false, snapshot: null, steps: [], yaml: '' };
  let selectedNode = null;
  let selectedPoint = null;
  let lastSnapshotId = null;
  let selectorPreview = null;
  const traceOption = element('stepTrace');
  traceOption.checked = false;
  traceOption.addEventListener('change', () => { element('traceWarning').hidden = !traceOption.checked; });
  const send = (type, extra = {}) => {
    const trace = traceOption.checked && ['replay','runFile','debugFile','debugFailure','debugStep','runFileWithHap','rerun'].includes(type);
    host.postMessage({ type, ...extra, ...(trace && {stepTrace:true}) });
  };
  const workbench = window.createWorkbench(send, host.controls);
  const action = data => { if (state.connected && !state.busy) send('action', { action: data }); };
  const selectNode = (node, point = null) => {
    selectedNode = node;
    selectedPoint = point;
    selectorPreview = null;
    paintSelection(); paintSelectorPreview(); buttons();
    workbench.selection(selectedNode, selectedPoint, undefined, true);
    if (node && state.snapshot) send('previewSelector', { snapshotId: state.snapshot.snapshotId, nodeId: node.nodeId });
  };
  function label(node) { return node.text || node.hintText || node.resourceId || node.accessibilityText || node.className || node.nodeId; }
  function buttons() {
    const ready = state.connected && !state.busy;
    element('inspectWeb').disabled = !ready || !state.web?.inspect;
    element('connect').disabled = state.busy || state.connected;
    for (const id of ['disconnect', 'refresh', 'launch', 'back', 'inputAction', 'assertTextAction', 'swipe', 'screenshot']) element(id).disabled = !ready;
    const canSelect = ready && selectedNode && state.snapshot &&
      (state.snapshot.selectorPreviewVersion !== 1 || selectorPreview?.selected?.unique);
    element('tap').disabled = !canSelect || selectedNode.enabled === false;
    element('assertNode').disabled = !canSelect;
    element('coordinate').disabled = !ready || !selectedPoint || !state.snapshot;
    element('acceptHint').disabled = element('dismissHint').disabled = !ready || !state.suggestion;
    for (const id of ['groupRepeated', 'groupTouch', 'touchHints']) element(id).disabled = state.busy;
    element('copySelector').disabled = !ready || !selectorPreview?.selected?.unique;
    const watch = element('watchSelector');
    watch.hidden = state.snapshot?.selectorWatchVersion !== 1;
    watch.disabled = !canSelect || !selectedNode?.inApp || !selectorPreview?.selected?.source;
    watch.textContent = state.snapshot?.selectorHealth ? '改为跟踪此项' : '跟踪定位';
    element('stopWatch').disabled = !ready || !state.snapshot?.selectorHealth;
    for (const id of ['save', 'replay', 'clear']) element(id).disabled = state.busy || !state.stepCount;
    element('artifacts').disabled = !state.artifactsDir;
    element('replayFailure').hidden = !state.hasReplayFailure;
    element('replayFailure').disabled = state.busy;
    element('stop').disabled = state.run?.active
      ? !state.run.canStop || state.run.status === '正在停止'
      : !state.busy && !state.connected;
    traceOption.disabled = state.busy || !!state.run?.active;
    element('runFile').disabled = state.busy;
    element('runFileWithHap').disabled = state.busy;
    element('startTouch').disabled = state.busy;
    element('stopTouch').disabled = !state.touch?.active || state.touch.stopping;
    element('replayTouch').disabled = state.busy || !state.touch?.canReplay;
    element('checkTouchSyntax').disabled = !state.touch?.canReplay;
    element('runArtifacts').disabled = !state.run?.artifacts;
    element('history').disabled = state.busy;
    element('listTraces').disabled = state.busy || state.connected;
    element('openTrace').disabled = state.busy || state.connected || !element('archiveNames').value;
    element('rerun').disabled = state.busy || state.run?.status === '结果未确认' || !(state.run?.release || state.run?.notStarted);
    element('runPreview').disabled = !state.run?.active || !state.run.canPreview || state.run.status === '正在停止';
    element('runEvidence').hidden = !state.run?.artifacts || state.run.active || state.run.status === '通过';
    element('exportEvidence').hidden = !state.canExportEvidence;
    element('exportEvidence').disabled = state.busy || state.exportingEvidence;
    element('artifacts').disabled = !state.artifactsDir && !state.run?.artifacts;
    host.controls?.();
  }
  function paintRun(run) {
    element('runStatus').textContent = state.preparing ? state.preparing + '…' : !run ? '尚未运行' : run.notStarted ? '检查未通过，未占用设备' :
      run.status + (run.active ? '' : run.release ? ' · 设备已释放' : ' · 设备释放未确认');
    element('runReason').textContent = run?.failureReason || '';
    element('runReason').hidden = !!state.preparing || !element('runReason').textContent;
    element('runPreview').checked = !!run?.preview;
    element('runPreviewStatus').hidden = !run?.preview || !!run.frame;
    element('runFrame').hidden = !run?.preview || !run.frame;
    const src = run?.preview && run.frame ? 'data:image/png;base64,' + run.frame : '';
    if (src && element('runFrame').getAttribute('src') !== src) element('runFrame').src = src;
    if (!src) element('runFrame').removeAttribute('src');
  }
  function paintSelection() {
    const highlight = element('highlight');
    const marker = element('point');
    highlight.hidden = !selectedNode || !state.snapshot;
    marker.hidden = !selectedPoint || !state.snapshot;
    if (selectedNode && state.snapshot) {
      const { left, top, right, bottom } = selectedNode.bounds;
      const x = Math.max(0, left), y = Math.max(0, top);
      highlight.style.left = `${100 * x / state.snapshot.width}%`;
      highlight.style.top = `${100 * y / state.snapshot.height}%`;
      highlight.style.width = `${100 * Math.max(0, Math.min(right, state.snapshot.width) - x) / state.snapshot.width}%`;
      highlight.style.height = `${100 * Math.max(0, Math.min(bottom, state.snapshot.height) - y) / state.snapshot.height}%`;
      element('selection').textContent = `${label(selectedNode)} · ${selectedNode.className} · [${left}, ${top}, ${right}, ${bottom}]`;
    } else element('selection').textContent = selectedPoint ? `坐标 (${selectedPoint.x}, ${selectedPoint.y})；此处没有可选控件。` : '尚未选择控件';
    if (selectedPoint && state.snapshot) {
      marker.style.left = `${100 * selectedPoint.x / state.snapshot.width}%`;
      marker.style.top = `${100 * selectedPoint.y / state.snapshot.height}%`;
    }
    const matches = new Set(selectorPreview?.selected?.matches || []);
    for (const button of element('nodes').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.nodeId === selectedNode?.nodeId));
      button.classList.toggle('selector-match', matches.has(button.dataset.nodeId));
    }
  }
  function paintSelectorPreview() {
    element('selectorPreview').hidden = !selectorPreview || !selectedNode;
    const list = element('selectorCandidates');
    list.replaceChildren();
    element('selectorNote').textContent = selectorPreview?.note || '';
    const fields = { 'resource-id': '控件 ID', text: '文字', hintText: '提示', accessibilityText: '无障碍文本' };
    for (const candidate of selectorPreview?.candidates || []) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      const source = candidate.source ? fields[candidate.source] + (candidate.parentNodeId ? ' · 容器内 · ' : ' · ') : '';
      button.textContent = `${source}${candidate.yaml} · 控件树匹配 ${candidate.count} 项`;
      button.setAttribute('aria-pressed', String(candidate === selectorPreview.selected));
      button.addEventListener('click', () => {
        selectorPreview.selected = candidate;
        paintSelection(); paintSelectorPreview(); buttons();
        workbench.selection(selectedNode, selectedPoint, candidate);
        list.querySelector('[aria-pressed="true"]')?.focus();
      });
      item.append(button); list.append(item);
    }
  }
  element('screen').addEventListener('click', event => {
    if (!state.snapshot || state.busy) return;
    const point = HarmonyOSGeometry.pointInImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), state.snapshot.width, state.snapshot.height);
    selectNode(point ? HarmonyOSGeometry.nodesAtPoint(state.snapshot.nodes, point)[0] || null : null, point);
  });
  function paintSelectorHealth() {
    const health = state.snapshot?.selectorHealth;
    const box = element('selectorHealth');
    box.hidden = !health;
    if (!health) return;
    const field = { 'resource-id': '控件 ID', text: '文本', hintText: '提示语', accessibilityText: '无障碍文本' }[health.source];
    const explanation = {
      UNIQUE: '当前唯一匹配，中心点命中控件或其子节点。',
      MISSING: '当前树中已找不到原定位。请检查页面、文案和控件 ID。',
      AMBIGUOUS: '同一定位匹配了多个控件。请检查重名项和画面外的控件，改用唯一标识。',
      HIDDEN: '控件仍在树中，画面中没有可用区域。',
      DISABLED: '控件已禁用。可以检查状态，暂不能点击。',
      COVERED: '中心点命中其他控件，可能有弹层遮挡。',
      WEB_CHANGED: 'WebView 标识或窗口已变化，请重新核对网页和目标。',
      WEB_UNKNOWN: '缺少 WebView 标识或窗口信息，无法确认是否仍在原网页。',
      FOREIGN: '无法确认匹配项属于当前应用，请核对前台窗口。',
      CHANGED: '匹配项的控件类型或 ID 已变，请核对是否仍是同一项。',
      UNKNOWN: '无法从当前布局确认中心点命中位置。',
    }[health.status];
    element('healthCount').textContent = `${field} · 1 → ${health.count} 项`;
    element('healthDetail').textContent = [
      explanation, health.moved ? '控件中心位置已变。' : '', health.labelChanged ? '控件文案已变。' : '',
    ].join('');
    box.dataset.tone = health.status === 'UNIQUE' ? 'match' : 'review';
  }
  element('watchSelector').addEventListener('click', () => {
    if (!selectedNode?.inApp || !selectorPreview?.selected?.unique || state.busy || !state.snapshot) return;
    send('watchSelector', { snapshotId: state.snapshot.snapshotId, nodeId: selectedNode.nodeId, source: selectorPreview.selected.source,
      ...(selectorPreview.selected.parentNodeId ? { parentNodeId: selectorPreview.selected.parentNodeId } : {}) });
  });
  element('stopWatch').addEventListener('click', () => {
    if (state.snapshot?.selectorHealth && !state.busy) send('watchSelector', { snapshotId: state.snapshot.snapshotId, clear: true });
  });
  element('copySelector').addEventListener('click', () => {
    if (selectedNode && selectorPreview?.selected?.unique) send('copySelector', {
      snapshotId: state.snapshot?.snapshotId, nodeId: selectedNode.nodeId, yaml: selectorPreview.selected.yaml,
    });
  });
  for (const id of ['connect', 'disconnect', 'refresh', 'save', 'replay', 'replayFailure', 'clear', 'stop', 'artifacts', 'runFile', 'runFileWithHap', 'rerun', 'history', 'startTouch', 'stopTouch', 'replayTouch', 'checkSyntax', 'checkTouchSyntax', 'saveBaseline', 'calibrate']) element(id).addEventListener('click', () => send(id));
  element('runPreview').addEventListener('change', event => send('runPreview', { enabled: event.currentTarget.checked }));
  element('runArtifacts').addEventListener('click', () => send('artifacts'));
  element('runEvidence').addEventListener('click', () => send('replayFailure'));
  element('exportEvidence').addEventListener('click', () => send('exportEvidence'));
  element('launch').addEventListener('click', () => action({ type: 'launchApp' }));
  element('back').addEventListener('click', () => action({ type: 'back' }));
  function useSelection(type) {
    if (!selectedNode || !state.snapshot || (type === 'tapOn' && selectedNode.enabled === false)) return;
    const current = selectorPreview?.selected;
    if (state.snapshot.selectorPreviewVersion === 1 && !current?.unique) return;
    action({ type, snapshotId: state.snapshot.snapshotId, nodeId: selectedNode.nodeId,
      ...(current?.source ? { selectorSource: current.source } : {}),
      ...(current?.parentNodeId ? { parentNodeId: current.parentNodeId } : {}) });
  }
  for (const id of ['acceptHint', 'dismissHint']) {
    element(id).addEventListener('click', () => {
      if (!state.busy && state.suggestion) send(id, { snapshotId: state.suggestion.snapshotId });
    });
  }
  for (const id of ['groupRepeated', 'groupTouch', 'touchHints']) {
    element(id).addEventListener('change', () => {
      if (!state.busy) send(id === 'groupTouch' ? 'groupRepeated' : id, { enabled: element(id).checked });
    });
  }
  element('tap').addEventListener('click', () => useSelection('tapOn'));
  element('assertNode').addEventListener('click', () => useSelection('assertVisible'));
  element('inspectWeb').addEventListener('click', () => {
    if (!state.busy && state.web?.inspect && state.snapshot) send('inspectWeb', { snapshotId: state.snapshot.snapshotId });
  });
  element('coordinate').addEventListener('click', () => { if (selectedPoint && state.snapshot) action({ type: 'tapOn', snapshotId: state.snapshot.snapshotId, point: selectedPoint }); });
  element('inputAction').addEventListener('click', () => action({ type: 'inputText', text: element('input').value }));
  element('assertTextAction').addEventListener('click', () => action({ type: 'assertVisible', text: element('assertText').value }));
  element('swipe').addEventListener('click', () => action({ type: 'swipe', direction: element('direction').value, duration: 600 }));
  element('screenshot').addEventListener('click', () => action({ type: 'takeScreenshot', name: element('screenshotName').value }));
  window.addEventListener('message', event => {
    if (host.local && (event.origin !== window.location.origin || event.source !== window)) return;
    if (!event.data || typeof event.data !== 'object') return;
    if (['notice','workbenchSource','traceOptions'].includes(event.data.type)) { workbench.message(event.data); return; }
    if (event.data?.type === 'selectorPreview') {
      const { snapshotId, nodeId, candidates } = event.data;
      if (snapshotId === state.snapshot?.snapshotId && nodeId === selectedNode?.nodeId) {
        selectorPreview = { candidates, note: event.data.note, selected:
          candidates.find(candidate => candidate.unique && candidate.source === event.data.preferred) ||
          candidates.find(candidate => candidate.unique) || candidates[0] };
        paintSelection(); paintSelectorPreview(); buttons();
        workbench.selection(selectedNode, selectedPoint, selectorPreview.selected);
      }
      return;
    }
    if (event.data?.type === 'clearEvidence' || event.data?.type === 'stepEvidence') {
      const evidence = event.data;
      if (evidence.id && evidence.id !== state.run?.id) return;
      const panel = element('stepEvidence');
      panel.hidden = evidence.type === 'clearEvidence';
      element('evidenceHeading').textContent = evidence.stepLabel ? `步骤证据 · ${evidence.stepLabel}` : '步骤证据';
      element('evidenceReason').textContent = evidence.reason || (evidence.links?.length || evidence.images?.length || evidence.code ? '' : '本步骤暂无可用产物。');
      const timing = element('evidenceTiming');
      timing.hidden = !Number.isSafeInteger(evidence.elapsedMs);
      timing.textContent = timing.hidden ? '' : `步骤耗时 ${(evidence.elapsedMs / 1000).toFixed(2)} 秒`;
      const channel = element('evidenceTransport');
      channel.replaceChildren();
      for (const note of evidence.transportNotes || []) {
        const item = document.createElement('li');
        item.textContent = note;
        channel.append(item);
      }
      channel.hidden = !channel.childElementCount;
      const waits = element('evidenceWaits');
      waits.replaceChildren();
      for (const wait of evidence.elementWaits || []) {
        const item = document.createElement('li');
        const condition = wait.condition === 'visible' ? '等待控件出现' : '等待控件消失';
        const result = wait.satisfied ? '条件满足' : '条件未满足';
        item.textContent = `${condition} · ${result} · 实际 ${wait.elapsedMs} ms / 查询预算 ${wait.budgetMs} ms`;
        waits.append(item);
      }
      waits.hidden = !waits.childElementCount;
      const faults = element('evidenceFaults');
      faults.replaceChildren();
      for (const fault of evidence.faultSummaries || []) {
        const item = document.createElement('li');
        item.textContent = fault;
        faults.append(item);
      }
      faults.hidden = !faults.childElementCount;
      element('evidenceLog').textContent = evidence.log || '';
      element('logBox').hidden = !evidence.log;
      {
        const items = evidence.comparison;
        const gallery = element('comparisonImages');
        gallery.replaceChildren();
        for (const item of items || []) {
          const frame = document.createElement('figure');
          const image = document.createElement('img');
          image.src = item.image;
          image.alt = item.label;
          const caption = document.createElement('figcaption');
          caption.textContent = item.label;
          frame.append(image, caption);
          gallery.append(frame);
        }
        gallery.hidden = !gallery.childElementCount;
      }
      element('comparisonNote').textContent = evidence.note || '';
      element('comparisonNote').hidden = !evidence.note;
      const links = element('evidenceLinks');
      links.replaceChildren();
      for (const [index, label] of (evidence.links || []).entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = label;
        button.addEventListener('click', () => send('openEvidence', { index, request: evidence.request }));
        links.append(button);
      }
      workbench.message(evidence);
      return;
    }
    if (!event.data || event.data.type !== 'state') return;
    state = event.data;
    element('webContext').hidden = !state.web;
    element('webTitle').textContent = state.web?.title ?? '';
    element('webDetail').textContent = state.checkingWeb ? '正在核对当前页面…' : state.web?.detail ?? '';
    element('inspectWeb').hidden = !state.web?.inspect;
    element('status').textContent = state.preparing ? state.preparing + '…' : state.message;
    element('touchStatus').textContent = state.touch?.status ?? '';
    element('touchHints').checked = !!state.touchHints;
    element('groupTouch').checked = element('groupRepeated').checked = !!state.groupRepeated;
    element('assertionHint').hidden = !state.suggestion;
    element('hintReason').textContent = state.suggestion?.reason ?? '';
    element('hintYaml').textContent = state.suggestion?.yaml ?? '';
    element('status').classList.toggle('busy', state.busy);
    if (typeof state.yaml === 'string') element('yaml').value = state.yaml;
    element('stepCount').textContent = `${state.stepCount} 步`;
    element('screen').hidden = !state.snapshot;
    paintSelectorHealth();
    element('empty').hidden = !!state.snapshot;
    if (!state.snapshot) {
      element('emptyTitle').textContent = !state.connected ? '连接设备后显示画面' :
        state.busy ? '正在更新设备画面…' : '设备已连接，暂未取得画面';
      element('emptyHint').textContent = !state.connected ? '在截图或控件树里选择目标，执行操作生成 YAML。' :
        state.busy ? '画面更新后可以继续选择控件。' : '请检查应用是否在前台，再点「刷新」。';
    }
    element('dimensions').textContent = state.snapshot ? `${state.snapshot.width} × ${state.snapshot.height}` : '';
    if (lastSnapshotId !== state.snapshot?.snapshotId) {
      selectedNode = null; selectedPoint = null; selectorPreview = null;
      paintSelectorPreview();
      lastSnapshotId = state.snapshot?.snapshotId;
      element('nodes').replaceChildren();
      if (state.snapshot) {
        element('screen').src = `data:image/png;base64,${state.snapshot.screenshot.base64}`;
        for (const node of state.snapshot.nodes) {
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'node'; button.dataset.nodeId = node.nodeId;
          button.textContent = `${node.parentId === null ? '' : '↳ '}${label(node)} · ${node.className}`;
          button.title = `ID: ${node.resourceId}\n文字: ${node.text}\n提示: ${node.hintText}`;
          button.addEventListener('click', () => { if (!state.busy) selectNode(node); });
          element('nodes').appendChild(button);
        }
      } else element('screen').removeAttribute('src');
    }
    element('nodeCount').textContent = state.snapshot ? `(${state.snapshot.nodes.length})` : '';
    paintRun(state.run); paintSelection(); buttons();
    workbench.update(state);
  });
  buttons(); send('ready');
})();
