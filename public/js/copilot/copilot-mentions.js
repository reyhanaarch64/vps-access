function getCopilotMentionToken() {
  const input = $('#copilotInput');
  if (input.selectionStart !== input.selectionEnd) return null;
  const cursor = input.selectionStart;
  const before = input.value.slice(0, cursor);
  const start = before.lastIndexOf('@');
  if (start < 0 || (start > 0 && /[a-zA-Z0-9._+-]/.test(before[start - 1]))) return null;
  const value = before.slice(start);
  const fileMention = value.toLowerCase().startsWith('@file:');
  if (!value || (!fileMention && /\s/.test(value))) return null;
  let end = cursor;
  if (!fileMention) {
    while (end < input.value.length && !/\s/.test(input.value[end])) end++;
  }
  return { start, end, value };
}

async function loadCopilotMentionServers() {
  if (Date.now() - CP.mentionServersAt < 15000) return CP.mentionServers;
  if (CP.mentionServersPromise) return CP.mentionServersPromise;
  CP.mentionServersPromise = api('GET', '/copilot/mcp/servers').then(result => {
    CP.mentionServers = (result.servers || []).map(server => ({
      name: server.name,
      tools: Array.isArray(server.tools) ? server.tools.length : 0
    }));
    CP.mentionServersAt = Date.now();
    return CP.mentionServers;
  }).finally(() => { CP.mentionServersPromise = null; });
  return CP.mentionServersPromise;
}

function hideCopilotMentionSuggestions() {
  const list = $('#copilotMentionList');
  if (list) {
    list.hidden = true;
    list.classList.add('hidden');
    list.replaceChildren();
  }
  const input = $('#copilotInput');
  if (input) {
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  CP.mentionChoices = [];
  CP.mentionToken = null;
}

function setCopilotMentionChoice(index) {
  if (!CP.mentionChoices.length) return;
  CP.mentionChoiceIndex = (index + CP.mentionChoices.length) % CP.mentionChoices.length;
  $$('.copilot-mention-option', $('#copilotMentionList')).forEach((option, optionIndex) => {
    const active = optionIndex === CP.mentionChoiceIndex;
    option.classList.toggle('active', active);
    option.setAttribute('aria-selected', String(active));
  });
}

function selectCopilotMention(choice) {
  const input = $('#copilotInput');
  const token = CP.mentionToken || getCopilotMentionToken();
  if (!token || !choice) return;
  if (choice.kind === 'info') {
    hideCopilotMentionSuggestions();
    return;
  }
  if (choice.disabled) return;
  if (choice.kind === 'file') {
    if (choice.type === 'directory') {
      const insertion = '@file:' + choice.path + '/';
      input.value = input.value.slice(0, token.start) + insertion + input.value.slice(token.end);
      const cursor = token.start + insertion.length;
      input.focus();
      input.setSelectionRange(cursor, cursor);
      hideCopilotMentionSuggestions();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const file = {
      id: 'mention:' + choice.path,
      source: 'mention',
      path: choice.path,
      originalName: choice.name,
      category: choice.category || 'text',
      size: choice.size,
      modified: choice.modified
    };
    if (!CP.pendingFiles.some(pending => pending.source === 'mention' && pending.path === file.path)) {
      CP.pendingFiles.push(file);
      renderCopilotPendingFiles();
      updateCopilotControls();
    }
    input.value = input.value.slice(0, token.start) + input.value.slice(token.end);
    input.focus();
    input.setSelectionRange(token.start, token.start);
    hideCopilotMentionSuggestions();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  const insertion = choice.value + (choice.keepOpen ? '' : ' ');
  input.value = input.value.slice(0, token.start) + insertion + input.value.slice(token.end);
  const cursor = token.start + insertion.length;
  input.focus();
  input.setSelectionRange(cursor, cursor);
  hideCopilotMentionSuggestions();
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function renderCopilotMentionSuggestions(choices, error, errorLabel = 'Konektor MCP gagal dimuat') {
  const list = $('#copilotMentionList');
  list.replaceChildren();
  CP.mentionChoices = choices;
  CP.mentionChoiceIndex = 0;
  if (error) list.append(h('div', 'copilot-mention-error', errorLabel + ': ' + error));
  if (!choices.length && !error) {
    hideCopilotMentionSuggestions();
    return;
  }
  if (choices.length) {
    choices.forEach((choice, index) => {
      const option = h('button', 'copilot-mention-option' + (index === 0 ? ' active' : ''));
      option.type = 'button';
      option.disabled = !!choice.disabled;
      option.id = 'copilotMentionOption' + index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === 0));
      const title = h('span', 'copilot-mention-option-title');
      title.append(ic(choice.icon), h('strong', null, choice.label || choice.value));
      option.append(title, h('small', null, choice.description));
      option.onmousedown = event => event.preventDefault();
      option.onclick = () => selectCopilotMention(choice);
      list.append(option);
    });
  }
  list.hidden = false;
  list.classList.remove('hidden');
  $('#copilotInput').setAttribute('aria-expanded', 'true');
  if (choices.length) $('#copilotInput').setAttribute('aria-activedescendant', 'copilotMentionOption0');
}

async function handleCopilotMentionInput() {
  const input = $('#copilotInput');
  const token = getCopilotMentionToken();
  if (!token) {
    hideCopilotMentionSuggestions();
    return;
  }
  const query = token.value.toLowerCase();
  const choices = [];
  if (query.length < '@file:'.length && '@file:'.startsWith(query)) {
    choices.push({
      value: '@file:',
      label: '@file:',
      icon: 'attach_file',
      description: 'cari file dalam scope filesystem panel',
      keepOpen: true
    });
  } else if (query.startsWith('@file:')) {
    const fileQuery = token.value.slice(6);
    try {
      await new Promise(resolve => setTimeout(resolve, 120));
      if (getCopilotMentionToken()?.value !== token.value) return;
      const result = await api('GET', '/copilot/file-suggestions?q=' + encodeURIComponent(fileQuery));
      if (getCopilotMentionToken()?.value !== token.value) return;
      result.items.forEach(item => choices.push({
        kind: 'file',
        type: item.type,
        path: item.path,
        name: item.name,
        size: item.size,
        modified: item.modified,
        category: item.category,
        disabled: !item.attachable,
        label: item.name,
        icon: item.type === 'directory' ? 'folder' : (COPILOT_FILE_ICONS[item.category] || 'attach_file'),
        description: item.type === 'directory'
          ? item.path + '/'
          : item.path + ' · ' + formatCopilotMentionFileSize(item.size) +
            (item.attachable ? ' · pilih untuk dilampirkan' : ' · format tidak didukung atau file terlalu besar')
      }));
      if (!choices.length) choices.push({
        kind: 'info',
        label: 'file tidak ditemukan',
        icon: 'search_off',
        description: 'coba ketik path folder atau nama file lain'
      });
    } catch (error) {
      if (getCopilotMentionToken()?.value === token.value) {
        CP.mentionToken = token;
        renderCopilotMentionSuggestions([], error.message || 'error tidak diketahui', 'File gagal dimuat');
      }
      return;
    }
    CP.mentionToken = token;
    renderCopilotMentionSuggestions(choices, null);
    return;
  }
  if ('@memory'.startsWith(query)) {
    choices.push({
      value: '@memory',
      label: '@memory',
      icon: 'psychology',
      description: 'paksa Copilot mencari, membaca, atau mengelola memori global'
    });
  }
  if ('@search'.startsWith(query)) {
    choices.push({
      value: '@search',
      label: '@search',
      icon: 'search',
      description: 'paksa Copilot mencari web dan mengambil halaman teks'
    });
  }
  if ('@visualize'.startsWith(query)) {
    choices.push({
      value: '@visualize',
      label: '@visualize',
      icon: 'auto_awesome',
      description: 'paksa Copilot menyisipkan visualisasi native'
    });
  }
  if ('@mcp'.startsWith(query)) {
    choices.push({
      value: '@mcp/',
      label: 'MCP connector',
      icon: 'hub',
      description: 'pilih konektor MCP yang akan dipakai',
      keepOpen: true
    });
  } else if (query.startsWith('@mcp/')) {
    try {
      const servers = await loadCopilotMentionServers();
      const currentToken = getCopilotMentionToken();
      if (!currentToken || currentToken.value !== token.value) return;
      const nameQuery = query.slice(5);
      servers
        .filter(server => !nameQuery || server.name.toLowerCase().startsWith(nameQuery))
        .forEach(server => choices.push({
          value: '@mcp/' + server.name,
          label: '@mcp/' + server.name,
          icon: 'hub',
          description: server.tools + ' tools · paksa penggunaan konektor ini'
        }));
    } catch (error) {
      const currentToken = getCopilotMentionToken();
      if (currentToken && currentToken.value === token.value) {
        CP.mentionToken = token;
        renderCopilotMentionSuggestions(choices, error.message || 'error tidak diketahui');
      }
      return;
    }
  }
  if (getCopilotMentionToken()?.value !== token.value) return;
  CP.mentionToken = token;
  renderCopilotMentionSuggestions(choices, null);
}

function handleCopilotMentionKeydown(event) {
  const list = $('#copilotMentionList');
  if (!list || list.hidden) return false;
  if (event.key === 'Escape') {
    event.preventDefault();
    hideCopilotMentionSuggestions();
    return true;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!CP.mentionChoices.length) return false;
    event.preventDefault();
    setCopilotMentionChoice(CP.mentionChoiceIndex + (event.key === 'ArrowDown' ? 1 : -1));
    $('#copilotInput').setAttribute('aria-activedescendant', 'copilotMentionOption' + CP.mentionChoiceIndex);
    return true;
  }
  const desktopEnter = event.key === 'Enter' && !window.matchMedia('(max-width: 680px)').matches;
  if (event.key === 'Tab' || desktopEnter) {
    if (!CP.mentionChoices.length) return false;
    event.preventDefault();
    selectCopilotMention(CP.mentionChoices[CP.mentionChoiceIndex]);
    return true;
  }
  return false;
}

function formatCopilotMentionFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'ukuran tidak diketahui';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
