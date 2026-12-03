function renderCopilotHistory(chat) {
  const box = $('#copilotMessages');
  box.replaceChildren();
  box.dataset.lastCopilotDate = '';
  CP.activities.clear();
  CP.workDrawer = null;
  CP.workList = null;
  CP.commandStates.clear();
  CP.assistantNode = null;
  CP.assistantText = '';
  CP.assistantSegment = null;
  CP.assistantMessageIds.clear();
  CP.visualizations.clear();
  CP.webSearches.clear();
  const assistantTurns = new Map();
  const history = [
    ...(chat.messages || []).map(message => ({ kind: 'message', at: message.at || 0, message })),
    ...(chat.activities || []).map(activity => ({ kind: 'activity', at: activity.startedAt || activity.endedAt || 0, activity }))
  ].sort((a, b) => a.at - b.at);
  history.forEach(item => {
    if (item.kind === 'message') {
      if (item.message.role === 'user') {
        CP.workDrawer = null;
        CP.workList = null;
        CP.commandStates.clear();
        assistantTurns.clear();
      }
      if (item.message.role === 'assistant' && item.message.turnId) {
        if (item.message.messageId) CP.assistantMessageIds.add(item.message.messageId);
        let body = assistantTurns.get(item.message.turnId);
        if (!body) {
          body = copilotMessage('assistant', '', item.message.at);
          assistantTurns.set(item.message.turnId, body);
        }
        body.closest('.copilot-message').dataset.turnId = item.message.turnId;
        appendCopilotMarkdown(body, item.message.content || '');
      } else {
        const interaction = item.message.interaction ||
          (item.message.role === 'user' ? parseLegacyInteractionMessage(item.message.content) : null);
        const body = copilotMessage(item.message.role, item.message.content, item.message.at,
          item.message.files, interaction);
        if (item.message.role === 'assistant' && item.message.turnId) {
          body.closest('.copilot-message').dataset.turnId = item.message.turnId;
        }
      }
      if (item.message.role === 'assistant') {
        if (item.message.interrupted) {
          const row = item.message.turnId
            ? assistantTurns.get(item.message.turnId)?.closest('.copilot-message')
            : [...box.querySelectorAll('.copilot-message.assistant')].at(-1);
          markCopilotMessageInterrupted(row);
        }
        if (item.message.messageId) CP.assistantMessageIds.add(item.message.messageId);
        CP.workDrawer = null;
        CP.workList = null;
        CP.commandStates.clear();
      }
      return;
    }
    const a = item.activity;
    if (a.kind === 'web_search') {
      if (a.id) CP.webSearches.add(a.id);
      const node = copilotActivity(a.id, a.success === false ? 'Gagal' : 'Pencarian selesai');
      $('.copilot-command-inline', node).textContent = 'Web search';
      $('.copilot-command-meta', node).textContent = a.query ? 'Query: ' + a.query : '';
      copilotActivityText(node).textContent = a.query || '';
      node.classList.toggle('failed', a.success === false);
      appendCopilotWebSources($('.copilot-tool-result', node), a.sources, a.id);
    } else if (a.kind === 'visualization') {
      if (a.id) CP.visualizations.add(a.id);
      let body = a.turnId && assistantTurns.get(a.turnId);
      if (!body) {
        body = copilotMessage('assistant', '', a.startedAt || a.endedAt || Date.now());
        if (a.turnId) assistantTurns.set(a.turnId, body);
      }
      body.append(copilotVisualizationNode(a.spec, a.id));
    } else if (a.kind === 'visualization_quiz_result') {
      const card = [...box.querySelectorAll('.copilot-visualization')]
        .find(element => element.dataset.visualizationId === a.visualizationId);
      if (card) updateCopilotQuizResult(card, a.result);
    } else if (a.kind === 'visualization_interaction_result') {
      const card = [...box.querySelectorAll('.copilot-visualization')]
        .find(element => element.dataset.visualizationId === a.visualizationId);
      if (card) updateCopilotInteractionResult(card, a.result || {});
    } else if (a.kind === 'command') {
      const label = a.running ? 'Berjalan' : (a.error ? 'Gagal' : (a.signal ? 'Dihentikan' : (a.code === 0 ? 'Selesai' : 'Kode ' + a.code)));
      const node = copilotCommandActivity(a.id, label, a.command, a.cwd);
      if (a.error || (a.code != null && a.code !== 0)) node.classList.add('failed');
      appendCopilotCommandOutput(node, a.output || '');
      if (a.error) appendCopilotCommandOutput(node, '\n' + a.error);
    } else {
      const node = copilotActivity(a.id, a.success ? 'Selesai' : 'Gagal');
      const toolLabel = a.toolName || a.name || 'MCP tool';
      $('.copilot-command-inline', node).textContent = a.serverName
        ? toolLabel + ' · ' + a.serverName
        : toolLabel;
      $('.copilot-command-meta', node).textContent = a.serverName ? 'Konektor MCP: ' + a.serverName : '';
      renderCopilotToolResult(node, a.result || { contents: [{ type: 'text', text: a.output || '' }] }, a.error, a.name);
      if (!a.success) node.classList.add('failed');
    }
  });
  if (!(chat.messages || []).length && !(chat.activities || []).length) {
    box.append(h('div', 'copilot-empty', 'Tanyakan sesuatu atau minta Copilot mengelola file dalam scope panel.'));
  }
}
function renderCopilotChats() {
  const list = $('#copilotChatList');
  list.replaceChildren();
  for (const id of CP.selectedChatIds) {
    if (!CP.chats.some(chat => chat.id === id)) CP.selectedChatIds.delete(id);
  }
  if (!CP.chats.length) {
    list.append(h('div', 'copilot-empty small', 'Belum ada chat.'));
    updateCopilotChatSelectionUI();
    return;
  }
  CP.chats.forEach(chat => {
    const item = h('button', 'copilot-chat-item' + (chat.id === CP.active ? ' active' : ''));
    item.type = 'button';
    item.dataset.chatId = chat.id;
    const selected = CP.selectedChatIds.has(chat.id);
    item.classList.toggle('selected', selected);
    item.setAttribute('aria-pressed', String(selected));
    const selectedIcon = h('span', 'ms copilot-chat-selected-icon', 'check_circle');
    selectedIcon.setAttribute('aria-hidden', 'true');
    item.append(selectedIcon);
    item.append(h('strong', null, chat.title || 'Chat baru'));
    if (chat.directory) item.append(h('small', null, chat.directory));
    item.append(h('small', null, fmtDate(chat.updatedAt) + (chat.running ? ' • berjalan' : '')));
    item.addEventListener('pointerdown', event => {
      if (CP.chatSelectionMode || event.isPrimary === false || event.button !== 0) return;
      clearTimeout(CP.chatPressTimer);
      CP.chatPressStart = { id: chat.id, x: event.clientX, y: event.clientY };
      const pointerId = event.pointerId;
      const finishPointer = pointerEvent => {
        if (pointerEvent.pointerId !== pointerId) return;
        document.removeEventListener('pointerup', finishPointer);
        document.removeEventListener('pointercancel', finishPointer);
        cancelLongPress(pointerEvent);
      };
      document.addEventListener('pointerup', finishPointer);
      document.addEventListener('pointercancel', finishPointer);
      CP.chatPressTimer = setTimeout(() => {
        CP.chatPressTimer = null;
        CP.chatPressStart = null;
        CP.suppressChatClickId = chat.id;
        selectCopilotChat(chat.id, item);
      }, 500);
    });
    item.addEventListener('pointermove', event => {
      if (!CP.chatPressStart || CP.chatPressStart.id !== chat.id) return;
      if (Math.hypot(event.clientX - CP.chatPressStart.x, event.clientY - CP.chatPressStart.y) > 12) {
        clearTimeout(CP.chatPressTimer);
        CP.chatPressTimer = null;
        CP.chatPressStart = null;
      }
    });
    const cancelLongPress = event => {
      clearTimeout(CP.chatPressTimer);
      CP.chatPressTimer = null;
      CP.chatPressStart = null;
      if (event.type === 'pointercancel' && CP.suppressChatClickId === chat.id) {
        CP.suppressChatClickId = null;
      } else if (event.type === 'pointerup' && CP.suppressChatClickId === chat.id) {
        clearTimeout(CP.chatClickSuppressTimer);
        CP.chatClickSuppressTimer = setTimeout(() => {
          CP.suppressChatClickId = null;
          CP.chatClickSuppressTimer = null;
        }, 0);
      }
    };
    item.onclick = event => {
      if (CP.suppressChatClickId === chat.id) {
        event.preventDefault();
        CP.suppressChatClickId = null;
        clearTimeout(CP.chatClickSuppressTimer);
        CP.chatClickSuppressTimer = null;
        return;
      }
      if (CP.chatSelectionMode) toggleCopilotChatSelection(chat.id, item);
      else loadCopilotChat(chat.id);
    };
    list.append(item);
  });
  updateCopilotChatSelectionUI();
}
function updateCopilotChatSelectionUI() {
  const selecting = CP.chatSelectionMode;
  $('#copilotHomeActions').classList.toggle('hidden', selecting);
  $('#copilotChatSelectionToolbar').classList.toggle('hidden', !selecting);
  $('#copilotChatSelectionCount').textContent = CP.selectedChatIds.size + ' dipilih';
  $('#copilotChatSelectAll').disabled = CP.bulkDeletingChats ||
    !CP.chats.length || CP.selectedChatIds.size === CP.chats.length;
  $('#copilotChatSelectionDelete').disabled = CP.bulkDeletingChats || !CP.selectedChatIds.size;
  $('#copilotChatSelectionCancel').disabled = CP.bulkDeletingChats;
}
function syncCopilotChatItemSelection(item, chatId) {
  const selected = CP.selectedChatIds.has(chatId);
  item.classList.toggle('selected', selected);
  item.setAttribute('aria-pressed', String(selected));
}
function selectCopilotChat(chatId, item) {
  CP.chatSelectionMode = true;
  CP.selectedChatIds.add(chatId);
  syncCopilotChatItemSelection(item, chatId);
  updateCopilotChatSelectionUI();
}
function toggleCopilotChatSelection(chatId, item) {
  if (CP.bulkDeletingChats) return;
  if (CP.selectedChatIds.has(chatId)) CP.selectedChatIds.delete(chatId);
  else CP.selectedChatIds.add(chatId);
  syncCopilotChatItemSelection(item, chatId);
  updateCopilotChatSelectionUI();
}
function cancelCopilotChatSelection() {
  if (CP.bulkDeletingChats) return;
  clearTimeout(CP.chatPressTimer);
  clearTimeout(CP.chatClickSuppressTimer);
  CP.chatPressTimer = null;
  CP.chatPressStart = null;
  CP.chatClickSuppressTimer = null;
  CP.suppressChatClickId = null;
  CP.chatSelectionMode = false;
  CP.selectedChatIds.clear();
  renderCopilotChats();
}
function selectAllCopilotChats() {
  CP.chats.forEach(chat => CP.selectedChatIds.add(chat.id));
  renderCopilotChats();
}
async function deleteSelectedCopilotChats() {
  const selectedIds = [...CP.selectedChatIds];
  if (!selectedIds.length || CP.bulkDeletingChats) return;
  const runningCount = selectedIds.filter(id => CP.chats.find(chat => chat.id === id)?.running).length;
  const warning = runningCount
    ? ' ' + runningCount + ' chat yang sedang berjalan akan dilewati.'
    : '';
  if (!(await confirmD(
    'Hapus ' + selectedIds.length + ' chat?',
    'Riwayat chat dan aktivitasnya akan dihapus.' + warning,
    'Hapus',
    true
  ))) return;

  CP.bulkDeletingChats = true;
  updateCopilotChatSelectionUI();
  const deletedIds = [];
  const failures = [];
  for (const id of selectedIds) {
    const chat = CP.chats.find(item => item.id === id);
    if (!chat || chat.running) continue;
    try {
      await api('DELETE', '/copilot/chats/' + encodeURIComponent(id));
      deletedIds.push(id);
    } catch (error) {
      failures.push({ title: chat.title || 'Chat', message: error.message || 'gagal dihapus' });
    }
  }

  if (deletedIds.includes(CP.active)) setActiveCopilotChat(null);
  CP.selectedChatIds.clear();
  CP.chatSelectionMode = false;
  CP.chats = CP.chats.filter(chat => !deletedIds.includes(chat.id));
  try {
    const data = await api('GET', '/copilot/chats');
    CP.chats = data.chats || [];
    if (CP.active && !CP.chats.some(chat => chat.id === CP.active)) setActiveCopilotChat(null);
  } catch (error) {
    failures.push({ title: 'Daftar chat', message: error.message || 'gagal diperbarui' });
  }
  CP.bulkDeletingChats = false;
  renderCopilotChats();
  updateCopilotControls();

  const skippedCount = runningCount;
  if (failures.length) {
    const detail = failures[0].title + ': ' + failures[0].message;
    toast(deletedIds.length + ' chat dihapus, ' + failures.length + ' gagal. ' + detail, 'err');
  } else {
    toast(deletedIds.length + ' chat dihapus' +
      (skippedCount ? ', ' + skippedCount + ' chat berjalan dilewati' : ''));
  }
}
