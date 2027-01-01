'use strict';

window.createLocalTransport = function () {
  const byId = id => document.getElementById(id);
  const launch = location.hash.slice(1);
  history.replaceState(null, '', '/');
  const theme = byId('theme');
  function appearance(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    theme.textContent = dark ? '浅色' : '深色';
    theme.setAttribute('aria-label', '切换到' + theme.textContent + '外观');
  }
  appearance(matchMedia('(prefers-color-scheme: dark)').matches);
  theme.onclick = () => appearance(document.documentElement.dataset.theme !== 'dark');
  const devices = byId('devices'), files = byId('files'), dialog = byId('draftDialog');
  const bundle = byId('bundle'), ability = byId('ability');
  let key, state = {}, preferredDevice, dialogAction;
  let ended = false, listing = false;
  const deliver = data => window.dispatchEvent(new MessageEvent('message', {
    source:window, origin:location.origin, data,
  }));
  const notice = message => deliver({type:'notice',message});
  const showError = error => notice(error instanceof Error ? error.message : '工作台连接异常。');

  function controls() {
    if (ended) return;
    const blocked = !!state.busy;
    for (const opt of devices.options) {
      if (!opt.value) continue;
      opt.dataset.original ||= opt.textContent;
      const own = state.connected && state.device === opt.value;
      opt.textContent = own ? opt.value + ' · 已连接当前应用' : opt.dataset.original;
    }
    const selected = devices.selectedOptions[0];
    const eligible = !listing && selected?.value && !selected.disabled;
    for (const control of [devices,bundle,ability]) control.disabled = !!(blocked || state.connected);
    files.disabled = !!blocked;
    byId('listDevices').disabled = !!(blocked || listing || state.connected);
    byId('listFiles').disabled = !!blocked;
    byId('browserCheck').disabled = blocked || !files.value;
    if (byId('mh-workbench').dataset.mode === 'debug' && !state.run) {
      byId('deviceLabel').textContent = devices.value || '未选择';
    }
    byId('connect').disabled = blocked || state.connected || !eligible || !bundle.value.trim();
    byId('debugFile').disabled = byId('runFile').disabled = blocked || !eligible || !files.value;
  }

  function receive(event) {
    switch (event.type) {
      case 'settings':
        bundle.value = event.appId || '';
        ability.value = event.abilityName || '';
        preferredDevice = event.device;
        return;
      case 'devices': {
        listing = false;
        const current = devices.value || preferredDevice;
        const rows = event.devices.map(device => {
          const option = new Option(device.label + ' · ' + device.description, device.label);
          option.disabled = !['available','touchRecovery','legacy'].includes(device.status);
          return option;
        });
        const label = event.failed ? '设备查询失败，请刷新' : rows.length ? '请选择设备' : '未找到设备';
        devices.replaceChildren(new Option(label,''), ...rows);
        const selected = rows.find(row => row.value === current) || (!current && rows.length === 1 && rows[0]);
        if (selected) devices.value = selected.value;
        controls();
        return;
      }
      case 'files': {
        const selected = event.selected || files.value;
        files.replaceChildren(new Option(event.files.length ? '请选择入口文件' : '未找到 YAML',''),
          ...event.files.map(name => new Option(name,name)));
        if (event.files.includes(selected)) files.value = selected;
        if (event.truncated) notice('项目较大，仅显示部分文件。请在更小的项目目录启动。');
        controls();
        return;
      }
      case 'saved': notice('已保存到项目根目录 · ' + event.name); return;
      case 'notice': break;
      case 'state':
        state = event;
        if (event.preparing) byId('notice').hidden = true;
        break;
    }
    deliver(event);
    controls();
  }

  function post(path, body, token = key, keepalive = false) {
    return fetch(path, {
      method:'POST', cache:'no-store', credentials:'omit', redirect:'error', keepalive,
      headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},
      body:JSON.stringify(body),
    });
  }
  async function command(data) {
    if (!key || ended) throw Error('当前页面未连接，请从终端重新启动工作台。');
    const response = await post('/command',data);
    if (!response.ok) throw Error('操作未确认，请检查当前连接。');
  }
  async function open() {
    devices.replaceChildren(new Option('正在查询设备…',''));
    listing = true;
    controls();
    if (!/^[0-9a-f]{64}$/.test(launch)) throw Error('请使用终端输出的完整一次性链接。');
    const session = await post('/session',{},launch);
    if (!session.ok) throw Error('入口链接已失效或已被使用，请回到原工作台。');
    key = (await session.json()).key;
    const response = await post('/events',{});
    if (!response.ok || !response.body) throw Error('无法连接本地工作台。');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    await command({type:'ready'});
    if (document.hidden) await command({type:'visible',enabled:false});
    let buffer = '';
    while (!ended) {
      const {value,done} = await reader.read();
      if (done) break;
      buffer += value;
      let pos;
      while ((pos = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0,pos);
        buffer = buffer.slice(pos + 1);
        if (line) receive(JSON.parse(line));
      }
    }
    if (!ended) throw Error('本地工作台已断开。请查看终端的收尾结果。');
  }

  function confirm(action) {
    const save = action === 'save';
    dialogAction = action;
    byId('draftTitle').textContent = save ? '保存 YAML' : '新建流程';
    byId('draftPrompt').textContent = save ? '文件将保存到项目根目录。已存在的同名文件会保留。' : '当前录制草稿将清空，已保存的文件不受影响。';
    byId('draftFile').hidden = !save;
    byId('draftFile').value = 'recorded-flow.yaml';
    byId('confirmDraft').textContent = save ? '保存文件' : '清空草稿';
    dialog.showModal();
    if (save) byId('draftFile').select();
  }
  byId('draftForm').addEventListener('submit',event => {
    event.preventDefault();
    dialog.close();
    command({type:dialogAction,name:byId('draftFile').value}).catch(showError);
  });
  byId('cancelDraft').onclick = () => dialog.close();
  devices.onchange = files.onchange = bundle.oninput = controls;
  byId('listDevices').onclick = () => {
    listing = true;
    controls();
    command({type:'listDevices'}).catch(error => {
      receive({type:'devices',devices:[],failed:true});
      showError(error);
    });
  };
  byId('listFiles').onclick = () => command({type:'listFiles'}).catch(showError);
  byId('browserCheck').onclick = () => command({type:'browserCheck',file:files.value}).catch(showError);
  document.addEventListener('visibilitychange', () => {
    if (key && !ended) command({type:'visible', enabled:!document.hidden}).catch(showError);
  });
  window.addEventListener('pagehide', () => {
    ended = true;
    if (key) void post('/close',{},key,true).catch(() => {});
  });
  async function download() {
    const response = await post('/report',{runId:state.run?.id});
    if (response.status === 409) return;
    if (!response.ok) throw Error('报告未导出。');
    const url = URL.createObjectURL(await response.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = 'maestro-evidence-' + state.run.id + '.html';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url),60000);
  }
  async function send(message) {
    if (message.type === 'ready') {
      try { await open(); }
      catch (error) {
        ended = true;
        for (const control of document.querySelectorAll('button,input,select')) control.disabled = true;
        byId('phase').textContent = '已断开';
        byId('status').textContent = '请在终端重新启动。';
        throw error;
      }
      return;
    }
    if (['connect','runFile','rerun','debugFile','debugFailure','debugStep','replay','browserCheck'].includes(message.type)) byId('notice').hidden = true;
    if (message.type === 'save' || message.type === 'clear') return confirm(message.type);
    if (message.type === 'copySelector') {
      await navigator.clipboard.writeText(message.yaml);
      notice('选择器已复制。');
      return;
    }
    if (message.type === 'exportEvidence') return download();
    return command({
      device:devices.value, file:files.value, appId:bundle.value.trim(),
      abilityName:ability.value.trim(), runId:state.run?.id, ...message,
    });
  }
  return { local:true, controls, postMessage:message => { void send(message).catch(showError); } };
};
