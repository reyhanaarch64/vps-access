async function loadCopilotChat(id, options = {}) {
  const loadSeq = ++CP.chatLoadSeq;
  try {
    const chat = await api('GET', '/copilot/chats/' + encodeURIComponent(id));
    if (loadSeq !== CP.chatLoadSeq) return;
    const listedChat = CP.chats.find(item => item.id === chat.id);
    if (listedChat) {
      listedChat.running = !!chat.running;
      listedChat.stopping = !!chat.stopping;
    }
    setActiveCopilotChat(chat.id);
    showCopilotScreen('chat');
    CP.after = chat.running ? Math.max(0, chat.turnStartSeq - 1) : chat.eventSeq;
    CP.replayUntil = chat.running ? chat.eventSeq : 0;
    CP.replayAssistantThroughSeq = chat.running ? (chat.replayAssistantThroughSeq || 0) : 0;
    renderCopilotHistory(chat);
    renderCopilotChats();
    updateCopilotControls();
    if (chat.running) await copilotPoll();
  } catch (e) {
    if (loadSeq === CP.chatLoadSeq && !options.quiet) {
      toast(e.message || 'Chat Copilot gagal dibuka', 'err');
    }
  }
}
async function loadCopilot() {
  if (CP.loading) return;
  CP.loading = true;
  try {
    const status = await api('GET', '/copilot/status');
    CP.authenticated = !!status.authenticated;
    CP.scope = status.scope;
    $('#copilotAuthText').textContent = CP.authenticated
      ? 'Login Copilot aktif' + (status.authType ? ' • ' + status.authType : '')
      : 'Login Copilot diperlukan untuk menautkan akun ke panel.';
    $('#copilotAuth').classList.toggle('warning', !CP.authenticated);
    if (CP.authenticated) {
      stopCopilotLoginPolling();
      CP.loginJobId = null;
      CP.loginOutput = '';
      $('#copilotLoginFlow').classList.add('hidden');
    } else if (status.loginFlow && status.loginFlow.id) {
      if (CP.loginJobId !== status.loginFlow.id) {
        CP.loginAfter = 0;
        CP.loginOutput = '';
      }
      CP.loginJobId = status.loginFlow.id;
      $('#copilotLoginFlow').classList.remove('hidden');
      if (!CP.loginPollTimer) CP.loginPollTimer = setInterval(pollCopilotLogin, 700);
    }
    const [data, settingsResult] = await Promise.all([
      api('GET', '/copilot/chats'),
      api('GET', '/copilot/settings').catch(() => null)
    ]);
    CP.chats = data.chats || [];
    if (settingsResult && settingsResult.settings) CP.settings = settingsResult.settings;
    CP.loaded = true;
    if (CP.active && !CP.chats.some(c => c.id === CP.active)) setActiveCopilotChat(null);
    if (!CP.active && CP.chats.length) setActiveCopilotChat(CP.chats[0].id);
    renderCopilotChats();
    updateCopilotControls();
    if (CP.autoOpenLastChat && CP.active) await loadCopilotChat(CP.active);
    else showCopilotScreen('home');
  } catch (e) {
    $('#copilotAuthText').textContent = e.message || 'Tidak dapat memeriksa login Copilot.';
    $('#copilotAuth').classList.add('warning');
  } finally {
    CP.loading = false;
    updateCopilotControls();
  }
}
function stopCopilotLoginPolling() {
  if (CP.loginPollTimer) clearInterval(CP.loginPollTimer);
  CP.loginPollTimer = null;
}
function showCopilotLoginOutput() {
  const clean = CP.loginOutput.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '\n');
  $('#copilotLoginOutput').textContent = clean;
  const url = clean.match(/https:\/\/github\.com\/login\/device(?:\?[^\s]*)?/i);
  const link = $('#copilotLoginUrl');
  if (url) {
    link.href = url[0].replace(/[.,;]+$/, '');
    link.classList.remove('hidden');
  } else link.classList.add('hidden');
  const code = clean.match(/\b[A-Z0-9]{4,8}-[A-Z0-9]{4,8}\b/i);
  $('#copilotLoginCode').textContent = code ? code[0] : '';
  $('#copilotLoginCopy').classList.toggle('hidden', !code);
}
async function startCopilotLogin() {
  if (CP.loginStarting || CP.authenticated) return;
  CP.loginStarting = true;
  updateCopilotControls();
  try {
    const allowPlaintext = await confirmD(
      'Simpan token Copilot?',
      'Server tidak memiliki system keychain. Jika setuju, token login disimpan tanpa enkripsi di ~/.vpsacc-copilot/config.json. Foldernya dibatasi untuk user yang menjalankan panel (saat ini root).',
      'Setuju & lanjutkan',
      true
    );
    if (!allowPlaintext) return;
    const result = await api('POST', '/copilot/login', { allowPlaintext: true });
    if (result.authenticated) {
      await loadCopilot();
      return;
    }
    CP.loginJobId = result.id;
    CP.loginAfter = 0;
    CP.loginOutput = 'Menunggu kode verifikasi dari GitHub…\n';
    $('#copilotLoginFlow').classList.remove('hidden');
    showCopilotLoginOutput();
    stopCopilotLoginPolling();
    CP.loginPollTimer = setInterval(pollCopilotLogin, 700);
    await pollCopilotLogin();
  } catch (e) {
    $('#copilotAuthText').textContent = e.message || 'Tidak dapat memulai login Copilot.';
    toast(e.message || 'Login Copilot gagal dimulai', 'err');
  } finally {
    CP.loginStarting = false;
    updateCopilotControls();
  }
}
async function pollCopilotLogin() {
  if (CP.loginPolling || !CP.loginJobId) return;
  CP.loginPolling = true;
  const id = CP.loginJobId;
  try {
    const result = await api('GET', '/copilot/login/' + encodeURIComponent(id) + '?after=' + CP.loginAfter);
    if (CP.loginJobId !== id) return;
    CP.loginOutput += result.output || '';
    CP.loginAfter = result.next;
    showCopilotLoginOutput();
    if (result.authenticated) {
      stopCopilotLoginPolling();
      CP.loginJobId = null;
      await loadCopilot();
    } else if (result.done) {
      stopCopilotLoginPolling();
      CP.loginJobId = null;
      $('#copilotAuthText').textContent = result.error || 'Login belum berhasil. Coba mulai login lagi.';
      $('#copilotLogin').classList.remove('hidden');
      $('#copilotLogin').disabled = false;
    }
  } catch (e) {
    if (e.status === 404) {
      stopCopilotLoginPolling();
      CP.loginJobId = null;
    }
    $('#copilotAuthText').textContent = e.message || 'Koneksi login Copilot terputus.';
  } finally {
    CP.loginPolling = false;
    updateCopilotControls();
  }
}
async function copilotPoll() {
  if (CP.polling || S.view !== 'copilot' || CP.screen !== 'chat' || !CP.active) return;
  CP.polling = true;
  const id = CP.active;
  try {
    const result = await api('GET', '/copilot/chats/' + encodeURIComponent(id) + '/events?after=' + CP.after);
    if (id !== CP.active) return;
    (result.events || []).forEach(event => handleCopilotEvent(event));
    CP.after = result.next;
    const chat = CP.chats.find(c => c.id === id);
    if (chat) {
      chat.running = !!result.running;
      chat.stopping = !!result.stopping;
    }
    updateCopilotControls();
    if (!result.running && (result.events || []).some(e => e.type === 'turn_end')) {
      const data = await api('GET', '/copilot/chats');
      CP.chats = data.chats || [];
      renderCopilotChats();
      updateCopilotControls();
      await loadCopilotChat(id);
    }
  } catch (e) {
    if (e.status !== 404) $('#copilotAuthText').textContent = e.message || 'Koneksi Copilot terputus.';
  } finally {
    CP.polling = false;
  }
}
function handleCopilotEvent(event) {
  const data = event.data || {};
  if (event.seq <= CP.replayAssistantThroughSeq &&
      ['turn_start', 'assistant_delta', 'assistant_final'].includes(event.type)) return;
  if (event.type === 'turn_start') {
    ensureCopilotDateSeparator(event.at || Date.now());
    CP.workDrawer = null;
    CP.workList = null;
    CP.commandStates.clear();
    CP.assistantText = '';
    CP.assistantSegment = null;
    copilotTyping();
    if (data.turnId) CP.assistantNode.closest('.copilot-message').dataset.turnId = data.turnId;
  } else if (event.type === 'title_updated') {
    const chat = CP.chats.find(item => item.id === CP.active);
    if (chat && typeof data.title === 'string') chat.title = data.title;
    updateCopilotControls();
    renderCopilotChats();
  } else if (event.type === 'assistant_delta') {
    if (data.messageId && CP.assistantMessageIds.has(data.messageId)) return;
    if (!CP.assistantNode) CP.assistantNode = copilotMessage('assistant', '', event.at || Date.now());
    if (data.turnId) CP.assistantNode.closest('.copilot-message').dataset.turnId = data.turnId;
    const segment = ensureCopilotAssistantSegment();
    CP.assistantText += data.text || '';
    renderCopilotAssistantResponse(segment, CP.assistantText);
    const row = CP.assistantNode.closest('.copilot-message');
    if (row) row.dataset.rawText = CP.assistantText;
    copilotScroll();
  } else if (event.type === 'assistant_final') {
    if (data.messageId && CP.assistantMessageIds.has(data.messageId)) return;
    if (!CP.assistantNode) CP.assistantNode = copilotMessage('assistant', '', event.at || Date.now());
    if (data.turnId) CP.assistantNode.closest('.copilot-message').dataset.turnId = data.turnId;
    if (typeof data.content === 'string' && data.content) {
      CP.assistantText = data.content;
    }
    if (CP.assistantText) {
      const segment = ensureCopilotAssistantSegment();
      renderCopilotAssistantResponse(segment, CP.assistantText, !data.continued);
      const row = CP.assistantNode.closest('.copilot-message');
      if (row) row.dataset.rawText = CP.assistantText;
    }
    if (data.continued) {
      CP.assistantText = '';
      CP.assistantSegment = null;
    } else {
      CP.assistantNode = null;
      CP.assistantSegment = null;
      CP.assistantText = '';
    }
    if (data.messageId) CP.assistantMessageIds.add(data.messageId);
  } else if (event.type === 'assistant_interrupted') {
    if (CP.assistantNode && CP.assistantNode.classList.contains('copilot-typing')) clearCopilotTyping();
    let row = CP.assistantNode && CP.assistantNode.closest('.copilot-message');
    if (!row && data.turnId) {
      row = [...$('#copilotMessages').querySelectorAll('.copilot-message.assistant')]
        .reverse().find(item => item.dataset.turnId === data.turnId);
    }
    if (!row) {
      const body = copilotMessage('assistant', '', data.at || Date.now());
      row = body.closest('.copilot-message');
    }
    if (data.turnId) row.dataset.turnId = data.turnId;
    if (typeof data.content === 'string' && data.content && row.dataset.rawText !== data.content) {
      const body = $('.copilot-message-body', row);
      renderCopilotAssistantResponse(body, data.content);
      row.dataset.rawText = data.content;
    }
    markCopilotMessageInterrupted(row);
    CP.assistantNode = null;
    CP.assistantText = '';
    CP.assistantSegment = null;
    copilotScroll();
  } else if (event.type === 'visualization') {
    if (data.id && CP.visualizations.has(data.id)) return;
    if (data.id) CP.visualizations.add(data.id);
    if (!CP.assistantNode) CP.assistantNode = copilotMessage('assistant', '', event.at || Date.now());
    if (CP.assistantNode.classList.contains('copilot-typing')) {
      CP.assistantNode.classList.remove('copilot-typing');
      CP.assistantNode.replaceChildren();
    }
    CP.assistantNode.append(copilotVisualizationNode(data.spec, data.id));
    CP.assistantSegment = null;
    CP.assistantText = '';
    copilotScroll();
  } else if (event.type === 'visualization_quiz_result') {
    const card = [...$('#copilotMessages').querySelectorAll('.copilot-visualization')]
      .find(element => element.dataset.visualizationId === data.visualizationId);
    if (card) updateCopilotQuizResult(card, data.result || {});
  } else if (event.type === 'visualization_interaction_result') {
    const card = [...$('#copilotMessages').querySelectorAll('.copilot-visualization')]
      .find(element => element.dataset.visualizationId === data.visualizationId);
    if (card) updateCopilotInteractionResult(card, data.result || {});
  } else if (event.type === 'web_sources') {
    if (data.id && CP.webSearches.has(data.id)) return;
    if (data.id) CP.webSearches.add(data.id);
    const node = CP.activities.get(data.id) || copilotActivity(data.id, 'Pencarian selesai');
    $('.copilot-command-inline', node).textContent = 'Web search';
    $('.copilot-command-state', node).textContent = 'Pencarian selesai';
    appendCopilotWebSources($('.copilot-tool-result', node), data.sources, data.id);
    CP.commandStates.set(data.id, 'Pencarian selesai');
    updateCopilotWorkSummary();
    copilotScroll();
  } else if (event.type === 'tool_start') {
    if (data.name === 'render_visualization') {
      return;
    } else if (data.name === 'web_search') {
      const node = copilotActivity(data.id, 'Mencari web');
      $('.copilot-command-inline', node).textContent = 'Web search';
      const query = data.args && data.args.query || '';
      $('.copilot-command-meta', node).textContent = query ? 'Query: ' + query : '';
      copilotActivityText(node).textContent = query;
    } else if (data.name === 'run_command' || data.name === 'run_safe_command') {
      const args = data.args || {};
      copilotCommandActivity(data.id, 'Menyiapkan command', args.command || args.action || data.name, args.cwd);
    } else {
      const state = data.name === 'find_mcp_tools'
        ? 'Mencari tool MCP'
        : 'Berjalan';
      const node = copilotActivity(data.id, state);
      copilotActivityText(node).textContent = JSON.stringify(data.args || {}, null, 2);
      const toolLabel = data.toolName || data.name || 'MCP tool';
      $('.copilot-command-inline', node).textContent = data.serverName
        ? toolLabel + ' · ' + data.serverName
        : toolLabel;
      $('.copilot-command-meta', node).textContent = data.serverName ? 'Konektor MCP: ' + data.serverName : '';
    }
  } else if (event.type === 'tool_complete') {
    if (data.name === 'render_visualization') return;
    if (data.name === 'web_search') {
      const node = CP.activities.get(data.id) || copilotActivity(data.id);
      node.classList.toggle('failed', !data.success);
      $('.copilot-command-state', node).textContent = data.success ? 'Pencarian selesai' : 'Gagal mencari web';
      if (!data.success) {
        const box = $('.copilot-tool-result', node);
        box.replaceChildren(h('pre', 'copilot-tool-result-error', data.error || 'Pencarian web gagal.'));
      }
      CP.commandStates.set(data.id, data.success ? 'Pencarian selesai' : 'Gagal mencari web');
      updateCopilotWorkSummary();
      return;
    }
    const node = CP.activities.get(data.id) || copilotActivity(data.id);
    if (node.classList.contains('copilot-tool-drawer')) {
      node.classList.toggle('failed', !data.success);
      $('.copilot-command-state', node).textContent = data.success ? 'Selesai' : 'Gagal';
      renderCopilotToolResult(node, data.result, data.error, data.name);
      CP.commandStates.set(data.id, data.success ? 'Selesai' : 'Gagal');
      updateCopilotWorkSummary();
    } else if (node.classList.contains('copilot-command-drawer')) {
      if (!data.success) node.classList.add('failed');
      if (data.error) appendCopilotCommandOutput(node, '\n' + data.error);
    }
  } else if (event.type === 'open_file') {
    const node = copilotActivity(data.id, 'File siap dibuka di editor');
    $('.copilot-command-inline', node).textContent = 'File';
    copilotActivityText(node).textContent = data.path || '';
    const actions = h('div', 'copilot-approval-actions');
    const button = h('button', 'btn', 'Buka di editor');
    button.type = 'button';
    button.onclick = async () => {
      button.disabled = true;
      try {
        const target = String(data.path || '');
        const slash = target.lastIndexOf('/');
        const directory = slash > 0 ? target.slice(0, slash) : '/';
        const name = target.slice(slash + 1);
        const chatId = CP.active;
        history.pushState({ nav: 1 }, '', hashEnc(directory));
        await load(directory);
        if (S.path !== directory) throw new Error('Direktori file tidak dapat dibuka.');
        if (!(await openEditor(name, chatId))) button.disabled = false;
      } catch (e) {
        button.disabled = false;
        toast(e.message || 'File gagal dibuka di editor', 'err');
      }
    };
    actions.append(button);
    node.append(actions);
  } else if (event.type === 'command_start') {
    const node = copilotCommandActivity(data.id, 'Berjalan', data.command || '', data.cwd || '');
    node.classList.remove('failed');
  } else if (event.type === 'command_output') {
    if (event.seq <= CP.replayUntil) return;
    const node = copilotCommandActivity(data.id, 'Berjalan');
    appendCopilotCommandOutput(node, data.text || '');
  } else if (event.type === 'command_end') {
    const label = data.error ? 'Gagal' : (data.signal ? 'Dihentikan' : (data.code === 0 ? 'Selesai' : 'Kode ' + data.code));
    const node = copilotCommandActivity(data.id, label);
    node.classList.toggle('failed', !!data.error || (data.code != null && data.code !== 0));
    if (data.error) appendCopilotCommandOutput(node, '\n' + data.error);
  } else if (event.type === 'approval_required' || event.type === 'mcp_approval_required') {
    if (event.type === 'mcp_approval_required') {
      showMcpApproval(data, CP.active);
      return;
    }
    const existing = CP.activities.get(data.id);
    const isCommand = !!(existing && existing.classList.contains('copilot-command-drawer'));
    const node = isCommand
      ? copilotCommandActivity(data.id, 'Menunggu persetujuan', data.command || '', data.cwd || '')
      : copilotActivity(data.id, 'Menunggu persetujuan command');
    if (isCommand) node.open = true;
    else copilotActivityText(node).textContent = '$ ' + data.command + '\nDi: ' + data.cwd;
    const actions = h('div', 'copilot-approval-actions' + (isCommand ? ' copilot-command-actions' : ''));
    [['Izinkan sekali', true], ['Tolak', false]].forEach(([label, approve]) => {
      const button = h('button', approve ? 'btn' : 'btn secondary', label);
      button.type = 'button';
      button.onclick = async () => {
        button.disabled = true;
        try {
          await api('POST', '/copilot/chats/' + encodeURIComponent(CP.active) + '/approvals/' + encodeURIComponent(data.id), { approve });
          actions.replaceChildren(h('span', 'copilot-note', approve ? 'Disetujui' : 'Ditolak'));
        } catch (e) {
          button.disabled = false;
          toast(e.message || 'Persetujuan gagal', 'err');
        }
      };
      actions.append(button);
    });
    if (isCommand) {
      const oldActions = $('.copilot-command-actions', node);
      if (oldActions) oldActions.replaceWith(actions);
      else $('.copilot-command-body', node).append(actions);
    } else node.append(actions);
  } else if (event.type === 'approval_result') {
    if (CP.mcpApprovals.has(data.id)) {
      dismissMcpApproval(data.id);
      return;
    }
    const node = CP.activities.get(data.id);
    const actions = node && $('.copilot-approval-actions', node);
    if (node && node.classList.contains('copilot-command-drawer')) {
      $('.copilot-command-state', node).textContent = data.approved ? 'Disetujui' : 'Ditolak';
    } else if (node) {
      $('.copilot-command-state', node).textContent = data.approved ? 'Disetujui' : 'Ditolak';
    }
    if (actions) actions.replaceChildren(h('span', 'copilot-note', (data.approved ? 'Disetujui' : 'Ditolak') + (data.reason ? ' • ' + data.reason : '')));
  } else if (event.type === 'error' || event.type === 'storage_error') {
    clearCopilotTyping();
    copilotMessage('system', data.message || 'Terjadi kesalahan Copilot.');
  } else if (event.type === 'turn_end') {
    clearCopilotTyping();
    CP.assistantNode = null;
    CP.assistantText = '';
    CP.assistantSegment = null;
  }
}

function showMcpApproval(data, chatId) {
  if (!data || !data.id || CP.mcpApprovals.has(data.id)) return;
  const overlay = h('div', 'ov dlg copilot-mcp-approval-overlay');
  const backdrop = h('div', 'back');
  const dialog = h('div', 'dialog copilot-mcp-approval');
  const body = h('div', 'dlg-body');
  const title = h('div', 'dlg-title', 'MCP tool meminta izin');
  const target = h('div', 'copilot-mcp-approval-target');
  target.append(h('strong', null, data.serverName || 'MCP'), h('span', null, data.title || data.toolName || 'Tool'));
  const args = h('pre', 'copilot-mcp-approval-args', JSON.stringify(data.args || {}, null, 2));
  const note = h('p', 'copilot-mcp-approval-note', data.readOnly
    ? 'Tool ini ditandai read-only oleh runtime. Opsi izin otomatis hanya berlaku untuk panggilan read-only tool ini; panggilan mutating atau unknown tetap meminta izin.'
    : 'Panggilan ini tidak ditandai read-only oleh runtime, jadi izin hanya berlaku sekali. Panggilan mutating atau unknown selalu perlu persetujuan.');
  const actions = h('div', 'copilot-mcp-approval-actions');
  const entry = { overlay, done: false, chatId };
  const submit = async (approve, rememberReadOnly) => {
    if (entry.done) return;
    entry.done = true;
    actions.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      await api('POST', '/copilot/chats/' + encodeURIComponent(chatId) + '/approvals/' + encodeURIComponent(data.id), {
        approve,
        rememberReadOnly: !!rememberReadOnly
      });
      CP.mcpApprovals.delete(data.id);
      if (overlay.isConnected) closeOv();
    } catch (error) {
      entry.done = false;
      actions.querySelectorAll('button').forEach(button => { button.disabled = false; });
      toast(error.message || 'Persetujuan MCP gagal', 'err');
    }
  };
  [
    { label: 'Izinkan sekali', approve: true, remember: false, cls: 'copilot-mcp-approval-once' },
    ...(data.canRememberReadOnly ? [
      { label: 'Izinkan otomatis untuk read-only', approve: true, remember: true, cls: 'copilot-mcp-approval-always' }
    ] : []),
    { label: 'Tolak', approve: false, remember: false, cls: 'copilot-mcp-approval-reject' }
  ].forEach(action => {
    const button = h('button', action.cls, action.label);
    button.type = 'button';
    button.onclick = () => submit(action.approve, action.remember);
    actions.append(button);
  });
  body.append(title, target, h('div', 'copilot-mcp-approval-args-label', 'Argumen (disanitasi)'), args, note);
  dialog.append(body, actions);
  overlay.append(backdrop, dialog);
  backdrop.onclick = () => closeOv();
  CP.mcpApprovals.set(data.id, entry);
  openOv(overlay, { onhide: () => { if (!entry.done) submit(false, false); } });
}

function dismissMcpApproval(id) {
  const entry = CP.mcpApprovals.get(id);
  if (!entry) return;
  entry.done = true;
  CP.mcpApprovals.delete(id);
  if (entry.overlay.isConnected) closeOv();
}
