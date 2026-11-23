'use strict';

function setView(view) {
  if (S.selecting) { S.selecting = false; S.sel.clear(); }
  S.view = view;
  if (view === 'copilot') showCopilotScreen('home');
  else closeCopilotTabDrawer();
  chrome();
  if (processPollTimer) { clearInterval(processPollTimer); processPollTimer = null; }
  if (CP.pollTimer) { clearInterval(CP.pollTimer); CP.pollTimer = null; }
  if (view === 'terminal') {
    if (!webTerminals.length) createWebTerminalSession();
    else {
      fitActiveWebTerminal();
      const cur = activeWebTerminal();
      if (cur && cur.term) try { cur.term.focus(); } catch (e) {}
    }
  } else if (view === 'packages') {
    loadPackages();
  } else if (view === 'processes') {
    refreshProcesses();
    processPollTimer = setInterval(() => { if (S.view === 'processes') refreshProcesses(); }, 2500);
  } else if (view === 'copilot') {
    loadCopilot();
    CP.pollTimer = setInterval(() => {
      if (CP.screen === 'chat') copilotPoll();
      else if (CP.screen === 'home') refreshCopilotHome();
    }, 350);
  }
}

const CP = {
  chats: [], active: LS.get('vpsacc_copilot_active', null), after: 0, replayUntil: 0, replayAssistantThroughSeq: 0, pollTimer: null, polling: false, loaded: false, chatLoadSeq: 0,
  chatSelectionMode: false, selectedChatIds: new Set(), chatPressTimer: null, chatPressStart: null, suppressChatClickId: null, chatClickSuppressTimer: null, bulkDeletingChats: false,
  assistantNode: null, assistantText: '', assistantSegment: null, activities: new Map(), workDrawer: null, workList: null, commandStates: new Map(),
  mcpApprovals: new Map(), assistantMessageIds: new Set(), visualizations: new Set(), webSearches: new Set(), busy: false, stoppingChatId: null, authenticated: false,
  mentionServers: [], mentionServersAt: 0, mentionServersPromise: null,
  mentionChoices: [], mentionChoiceIndex: 0, mentionToken: null,
  settings: null, screen: 'home', autoOpenLastChat: LS.get('vpsacc_copilot_auto_open_last', '0') === '1',
  hideTabMenu: LS.get('vpsacc_copilot_hide_tab_menu', '0') === '1', homePolling: false, homeRefreshAt: 0,
  loginJobId: null, loginAfter: 0, loginOutput: '', loginPollTimer: null, loginPolling: false, loginStarting: false,
  pendingFiles: [], uploadingFiles: false, fileObjectUrls: new Map()
};
let copilotDiagramSeq = 0;

const COPILOT_FILE_ICONS = {
  images: 'image', videos: 'movie', text: 'code', documents: 'description', archives: 'folder_zip'
};
function copilotFileUrl(id) {
  return '/api/copilot/files/' + encodeURIComponent(id) + '/content';
}
function revokeCopilotFileUrls() {
  for (const url of CP.fileObjectUrls.values()) URL.revokeObjectURL(url);
  CP.fileObjectUrls.clear();
}
async function cacheCopilotImage(file, blob) {
  if (!window.CopilotFileCache || file.category !== 'images') return;
  try {
    await window.CopilotFileCache.put({
      id: file.id, name: file.originalName, type: file.mimeType, blob
    });
  } catch (error) {
    console.warn('[copilot] gagal menyimpan cache gambar lokal', error);
    toast('gambar tersimpan di server, tetapi cache browser gagal disimpan', 'err');
  }
}
async function copilotFileBlob(file) {
  if (file.available) {
    const response = await fetch(copilotFileUrl(file.id), {
      headers: { Authorization: 'Bearer ' + S.token }
    });
    if (response.ok) {
      const blob = await response.blob();
      if (file.category === 'images') await cacheCopilotImage(file, blob);
      return blob;
    }
    if (response.status !== 410 && response.status !== 404) {
      let data = null;
      try { data = await response.json(); } catch (error) {}
      throw new Error(data && data.error || 'file gagal dimuat');
    }
  }
  if (file.category === 'images' && window.CopilotFileCache) {
    const cached = await window.CopilotFileCache.get(file.id);
    if (cached && cached.blob instanceof Blob) return cached.blob;
  }
  throw new Error('file sudah tidak tersedia');
}
function copilotFileObjectUrl(file, blob) {
  let url = CP.fileObjectUrls.get(file.id);
  if (!url) {
    url = URL.createObjectURL(blob);
    CP.fileObjectUrls.set(file.id, url);
  }
  return url;
}
function openCopilotMedia(file) {
  const overlay = h('div', 'ov copilot-media-viewer');
  const backdrop = h('div', 'back');
  const panel = h('div', 'copilot-media-viewer-panel');
  const close = h('button', 'copilot-media-viewer-close');
  close.type = 'button';
  close.title = 'Tutup';
  close.setAttribute('aria-label', 'Tutup pemutar media');
  close.append(ic('close'));
  const content = h('div', 'copilot-media-viewer-content');
  const caption = h('div', 'copilot-media-viewer-caption', file.originalName || 'file media');
  panel.append(close, content, caption);
  overlay.append(backdrop, panel);
  backdrop.onclick = () => closeOv();
  close.onclick = () => closeOv();
  openOv(overlay);

  if (file.category === 'videos') {
    const player = h('video', 'copilot-media-viewer-video');
    player.controls = true;
    player.preload = 'metadata';
    player.playsInline = true;
    content.append(player);
    api('POST', '/copilot/files/' + encodeURIComponent(file.id) + '/stream-ticket', {})
      .then(result => { if (player.isConnected) player.src = result.url; })
      .catch(error => {
        if (player.isConnected) content.replaceChildren(h('div', 'copilot-media-viewer-error',
          error.message || 'video sudah tidak tersedia'));
      });
    return;
  }

  const image = h('img', 'copilot-media-viewer-image');
  image.alt = file.originalName || 'gambar yang dikirim';
  content.append(image);
  copilotFileBlob(file)
    .then(blob => { if (image.isConnected) image.src = copilotFileObjectUrl(file, blob); })
    .catch(error => {
      if (image.isConnected) content.replaceChildren(h('div', 'copilot-media-viewer-error',
        error.message || 'gambar sudah tidak tersedia'));
    });
}
function renderCopilotMessageFiles(row, files) {
  const visibleFiles = Array.isArray(files)
    ? files.filter(file => file && typeof file.id === 'string')
    : [];
  if (!visibleFiles.length) return;
  const mediaCount = visibleFiles.filter(file =>
    file.category === 'images' || file.category === 'videos'
  ).length;
  const soloMedia = visibleFiles.length === 1 && mediaCount === 1;
  const container = h('div', 'copilot-message-attachments' +
    (soloMedia ? ' single-media' : '') + (mediaCount > 1 ? ' media-grid' : ''));
  row.append(container);
  visibleFiles.forEach(file => {
    if (file.category === 'images' || file.category === 'videos') {
      if (file.category === 'videos' && !file.available) {
        const item = h('div', 'copilot-message-attachment copilot-message-media-missing');
        item.dataset.fileId = file.id;
        const name = h('span', 'copilot-message-attachment-name', file.originalName || 'file');
        item.append(ic(COPILOT_FILE_ICONS.videos), name, h('span', null, 'video sudah tidak tersedia'));
        container.append(item);
        return;
      }
      const tile = h('button', 'copilot-message-media' + (soloMedia ? ' solo' : ''));
      tile.type = 'button';
      tile.title = 'Buka ' + (file.originalName || 'media');
      tile.setAttribute('aria-label', 'Buka ' + (file.category === 'videos' ? 'video ' : 'gambar ') +
        (file.originalName || 'lampiran'));
      if (file.category === 'videos') {
        const preview = h('video', 'copilot-message-media-preview video');
        preview.preload = 'metadata';
        preview.muted = true;
        preview.playsInline = true;
        preview.setAttribute('aria-hidden', 'true');
        preview.title = file.originalName || '';
        preview.dataset.fileId = file.id;
        tile.append(preview, h('span', 'ms copilot-message-media-play', 'play_arrow'));
        api('POST', '/copilot/files/' + encodeURIComponent(file.id) + '/stream-ticket', {})
          .then(result => { if (preview.isConnected) preview.src = result.url; })
          .catch(() => {
            if (!tile.isConnected) return;
            tile.disabled = true;
            tile.classList.add('missing');
            preview.remove();
            $('.copilot-message-media-play', tile)?.remove();
            tile.append(h('span', 'copilot-message-media-unavailable', 'video sudah tidak tersedia'));
          });
      } else {
        const preview = h('img', 'copilot-message-media-preview image');
        preview.alt = '';
        preview.loading = 'lazy';
        preview.dataset.fileId = file.id;
        tile.append(preview);
        copilotFileBlob(file).then(blob => {
          if (preview.isConnected) preview.src = copilotFileObjectUrl(file, blob);
        }).catch(() => {
          if (!tile.isConnected) return;
          tile.disabled = true;
          tile.classList.add('missing');
          preview.remove();
          tile.append(h('span', 'copilot-message-media-unavailable',
            'file tidak tersedia di perangkat ini'));
        });
      }
      tile.append(h('span', 'copilot-message-media-caption', file.originalName || 'file media'));
      tile.onclick = () => openCopilotMedia(file);
      container.append(tile);
      return;
    }
    const item = h('div', 'copilot-message-attachment');
    item.dataset.fileId = file.id;
    const name = h('span', 'copilot-message-attachment-name', file.originalName || 'file');
    item.append(ic(COPILOT_FILE_ICONS[file.category] || 'attach_file'), name);
    const download = h('button', 'copilot-file-download', 'unduh');
    download.type = 'button';
    download.onclick = async () => {
      download.disabled = true;
      try {
        const blob = await copilotFileBlob(file);
        const url = URL.createObjectURL(blob);
        const link = h('a');
        link.href = url;
        link.download = file.originalName || 'file';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) {
        toast(error.message || 'file gagal diunduh', 'err');
      } finally { download.disabled = false; }
    };
    if (!file.available) {
      item.classList.add('copilot-message-attachment-missing');
      item.append(h('span', null, 'file sudah tidak tersedia'));
    } else item.append(download);
    container.append(item);
  });
}
function renderCopilotPendingFiles() {
  const container = $('#copilotPendingFiles');
  if (!container) return;
  container.replaceChildren();
  CP.pendingFiles.forEach(file => {
    const item = h('div', 'copilot-pending-file');
    item.append(ic(COPILOT_FILE_ICONS[file.category] || 'attach_file'));
    item.append(h('span', 'copilot-pending-file-name', file.originalName));
    const remove = h('button', 'copilot-pending-file-remove');
    remove.type = 'button';
    remove.title = 'hapus lampiran dari pesan';
    remove.setAttribute('aria-label', 'hapus ' + file.originalName + ' dari pesan');
    remove.append(ic('close'));
    remove.onclick = () => {
      CP.pendingFiles = CP.pendingFiles.filter(pending => pending.id !== file.id);
      renderCopilotPendingFiles();
      updateCopilotControls();
    };
    item.append(remove);
    container.append(item);
  });
  container.classList.toggle('hidden', CP.pendingFiles.length === 0);
  container.classList.toggle('uploading', CP.uploadingFiles);
}
async function uploadCopilotFiles(event) {
  const input = event.currentTarget;
  const selected = [...input.files];
  input.value = '';
  if (!selected.length || !CP.active || CP.uploadingFiles || CP.busy) return;
  const chatId = CP.active;
  CP.uploadingFiles = true;
  renderCopilotPendingFiles();
  updateCopilotControls();
  let uploadedCount = 0;
  const errors = [];
  for (const selectedFile of selected) {
    const body = new FormData();
    body.append('file', selectedFile, selectedFile.name);
    try {
      const result = await api('POST', '/copilot/chats/' + encodeURIComponent(chatId) + '/files', body);
      const file = result.file;
      if (file.category === 'images') await cacheCopilotImage(file, selectedFile);
      if (CP.active === chatId) {
        CP.pendingFiles.push(file);
        renderCopilotPendingFiles();
      }
      uploadedCount++;
    } catch (error) {
      errors.push(selectedFile.name + ': ' + (error.message || 'upload gagal'));
    }
  }
  CP.uploadingFiles = false;
  renderCopilotPendingFiles();
  updateCopilotControls();
  if (uploadedCount && CP.active === chatId) await loadCopilotChat(chatId, { quiet: true });
  if (errors.length) toast(errors.join('\n'), 'err');
  else if (uploadedCount) toast(uploadedCount + ' file tersimpan');
}

function showCopilotScreen(screen) {
  CP.screen = screen;
  $('#copilotHome').classList.toggle('hidden', screen !== 'home');
  $('#copilotSettingsScreen').classList.toggle('hidden', screen !== 'settings');
  $('#copilotChatScreen').classList.toggle('hidden', screen !== 'chat');
  $('#copilotTabMenuButton').classList.toggle('hidden', screen !== 'home' || !CP.hideTabMenu);
  closeCopilotTabDrawer();
}
function closeCopilotTabDrawer() {
  const drawer = $('#copilotTabDrawer');
  const backdrop = $('#copilotTabBackdrop');
  const button = $('#copilotTabMenuButton');
  if (!drawer || !backdrop || !button) return;
  drawer.classList.add('hidden');
  backdrop.classList.add('hidden');
  drawer.setAttribute('aria-hidden', 'true');
  button.setAttribute('aria-expanded', 'false');
}
function toggleCopilotTabDrawer() {
  if (CP.screen !== 'home' || !CP.hideTabMenu) return;
  const drawer = $('#copilotTabDrawer');
  const backdrop = $('#copilotTabBackdrop');
  const button = $('#copilotTabMenuButton');
  const open = drawer.classList.contains('hidden');
  drawer.classList.toggle('hidden', !open);
  backdrop.classList.toggle('hidden', !open);
  drawer.setAttribute('aria-hidden', String(!open));
  button.setAttribute('aria-expanded', String(open));
}
function navigateFromCopilotHome(view) {
  closeCopilotTabDrawer();
  if (view === 'files') {
    setView('files');
    if (S.path !== S.home) go(S.home);
  } else setView(view);
}
async function refreshCopilotHome() {
  if (CP.homePolling || Date.now() - CP.homeRefreshAt < 2500 || S.view !== 'copilot' || CP.screen !== 'home') return;
  CP.homePolling = true;
  CP.homeRefreshAt = Date.now();
  try {
    const data = await api('GET', '/copilot/chats');
    if (S.view !== 'copilot' || CP.screen !== 'home') return;
    CP.chats = data.chats || [];
    if (CP.active && !CP.chats.some(chat => chat.id === CP.active)) setActiveCopilotChat(null);
    renderCopilotChats();
  } catch (error) {
    console.warn('[copilot] gagal memperbarui daftar chat', error);
  } finally {
    CP.homePolling = false;
  }
}

function getCopilotMentionToken() {
  const input = $('#copilotInput');
  if (input.selectionStart !== input.selectionEnd) return null;
  const cursor = input.selectionStart;
  const before = input.value.slice(0, cursor);
  const start = before.lastIndexOf('@');
  if (start < 0 || (start > 0 && /[a-zA-Z0-9._+-]/.test(before[start - 1]))) return null;
  const value = before.slice(start);
  if (!value || /\s/.test(value)) return null;
  let end = cursor;
  while (end < input.value.length && !/\s/.test(input.value[end])) end++;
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
  const insertion = choice.value + (choice.keepOpen ? '' : ' ');
  input.value = input.value.slice(0, token.start) + insertion + input.value.slice(token.end);
  const cursor = token.start + insertion.length;
  input.focus();
  input.setSelectionRange(cursor, cursor);
  hideCopilotMentionSuggestions();
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function renderCopilotMentionSuggestions(choices, error) {
  const list = $('#copilotMentionList');
  list.replaceChildren();
  CP.mentionChoices = choices;
  CP.mentionChoiceIndex = 0;
  if (error) list.append(h('div', 'copilot-mention-error', 'Konektor MCP gagal dimuat: ' + error));
  if (!choices.length && !error) {
    hideCopilotMentionSuggestions();
    return;
  }
  if (choices.length) {
    choices.forEach((choice, index) => {
      const option = h('button', 'copilot-mention-option' + (index === 0 ? ' active' : ''));
      option.type = 'button';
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

function setActiveCopilotChat(id) {
  const next = id || null;
  if (CP.active !== next) {
    CP.pendingFiles = [];
    renderCopilotPendingFiles();
    revokeCopilotFileUrls();
  }
  CP.active = next;
  if (CP.active) LS.set('vpsacc_copilot_active', CP.active);
  else LS.del('vpsacc_copilot_active');
}

function copilotScroll() {
  const box = $('#copilotMessages');
  box.scrollTop = box.scrollHeight;
}
function copilotDiagramNode(source) {
  const diagram = h('figure', 'copilot-diagram');
  const output = h('div', 'copilot-diagram-output');
  output.setAttribute('role', 'img');
  output.setAttribute('aria-label', 'Diagram Mermaid');
  const sourceDetails = h('details', 'copilot-diagram-source');
  const sourceCode = h('pre');
  sourceCode.textContent = source;
  sourceDetails.append(h('summary', null, 'Lihat kode Mermaid'), sourceCode);
  diagram.append(output, sourceDetails);

  if (!source.trim() || source.length > 12000 || source.split(/\r?\n/).length > 200) {
    output.append(h('div', 'copilot-diagram-error', 'Diagram kosong atau terlalu besar untuk dirender.'));
    return diagram;
  }
  if (typeof window.renderCopilotMermaid !== 'function' || !window.DOMPurify) {
    output.append(h('div', 'copilot-diagram-error', 'Renderer Mermaid tidak tersedia; buka kode sumber untuk melihat diagram.'));
    return diagram;
  }

  output.append(h('div', 'copilot-diagram-loading', 'Memuat diagram…'));
  window.renderCopilotMermaid('copilotMermaid' + (++copilotDiagramSeq), source)
    .then(result => {
      if (!diagram.isConnected) return;
      if (!result || typeof result.svg !== 'string') throw new Error('hasil SVG tidak valid');
      const clean = window.DOMPurify.sanitize(result.svg, {
        USE_PROFILES: { svg: true, svgFilters: true }
      });
      const template = document.createElement('template');
      template.innerHTML = clean;
      const svg = template.content.querySelector('svg');
      if (!svg) throw new Error('SVG diagram kosong');
      svg.querySelectorAll('a, foreignObject, image').forEach(element => element.remove());
      svg.querySelectorAll('*').forEach(element => {
        ['href', 'xlink:href'].forEach(attribute => {
          const value = element.getAttribute(attribute);
          if (value && !value.startsWith('#')) element.removeAttribute(attribute);
        });
      });
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Diagram Mermaid');
      output.replaceChildren(svg);
    })
    .catch(error => {
      if (!diagram.isConnected) return;
      output.replaceChildren(h('div', 'copilot-diagram-error',
        'Diagram gagal dirender. Lu masih bisa lihat kode sumber di bawah.'));
      console.warn('[copilot] diagram Mermaid gagal dirender', error);
    });
  return diagram;
}
function copilotSvgNode(source) {
  if (typeof window.renderCopilotSvg !== 'function') {
    return h('div', 'copilot-diagram-error', 'Renderer SVG tidak tersedia.');
  }
  return window.renderCopilotSvg(source);
}
function copilotHtmlRenderNode(source, height) {
  if (typeof window.renderCopilotHtml !== 'function') {
    return h('div', 'copilot-diagram-error', 'Renderer HTML preview tidak tersedia.');
  }
  return window.renderCopilotHtml(source, height);
}
function enhanceCopilotCodeBlocks(body, options = {}) {
  body.querySelectorAll('pre').forEach(pre => {
    const code = pre.querySelector('code');
    if (!code) return;

    const source = code.textContent || '';
    if (options.renderDiagrams !== false && code.classList.contains('language-mermaid')) {
      pre.replaceWith(copilotDiagramNode(source));
      return;
    }
    const languageClass = [...code.classList].find(name => name.startsWith('language-'));
    const language = languageClass && languageClass.slice('language-'.length).toLowerCase();
    let highlightedLanguage = '';
    if (language && window.hljs && window.hljs.getLanguage(language)) {
      try {
        const highlighted = window.hljs.highlight(source, { language, ignoreIllegals: true });
        code.innerHTML = highlighted.value;
        code.classList.add('hljs');
        highlightedLanguage = window.hljs.getLanguage(language).name || language;
      }
      catch (error) { console.warn('[copilot] syntax highlighting gagal', error); }
    }
    const lineCount = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
    const wrapper = h('div', 'copilot-code-block');
    const toolbar = h('div', 'copilot-code-toolbar');
    if (highlightedLanguage) {
      toolbar.append(h('span', 'copilot-code-language', highlightedLanguage));
    }
    const copy = h('button', 'copilot-code-button');
    copy.type = 'button';
    copy.title = 'Salin kode';
    copy.setAttribute('aria-label', 'Salin kode');
    copy.append(ic('content_copy'), h('span', null, 'Salin'));
    copy.onclick = async () => {
      copy.disabled = true;
      try {
        await copyText(source);
        copy.lastChild.textContent = 'Tersalin';
        setTimeout(() => { copy.lastChild.textContent = 'Salin'; }, 1400);
      } catch (error) {
        toast('Gagal menyalin kode', 'err');
      } finally {
        copy.disabled = false;
      }
    };
    toolbar.append(copy);

    if (lineCount > 50) {
      pre.classList.add('copilot-code-collapsed');
      const toggle = h('button', 'copilot-code-button copilot-code-toggle', 'Lihat selengkapnya');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.onclick = () => {
        const expanded = pre.classList.contains('copilot-code-collapsed');
        pre.classList.toggle('copilot-code-collapsed', !expanded);
        toggle.textContent = expanded ? 'Tutup' : 'Lihat selengkapnya';
        toggle.setAttribute('aria-expanded', String(expanded));
      };
      toolbar.append(toggle);
    }

    pre.parentNode.insertBefore(wrapper, pre);
    wrapper.append(toolbar, pre);
  });
}
function renderCopilotMarkdown(body, text, options = {}) {
  body.replaceChildren();
  try {
    if (window.marked && typeof window.marked.parse === 'function' && window.DOMPurify) {
      const html = window.marked.parse(text, { gfm: true });
      body.innerHTML = window.DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
      enhanceCopilotCodeBlocks(body, options);
    } else {
      body.textContent = text || '';
    }
  } catch (e) {
    body.textContent = text || '';
  }
}
const copilotFollowupsMarker = '<!-- copilot-followups:';
function copilotAssistantVisibleText(text) {
  const markerIndex = text.indexOf(copilotFollowupsMarker);
  if (markerIndex >= 0) return text.slice(0, markerIndex).trimEnd();
  for (let length = Math.min(text.length, copilotFollowupsMarker.length - 1); length > 0; length--) {
    if (text.endsWith(copilotFollowupsMarker.slice(0, length))) {
      return text.slice(0, -length).trimEnd();
    }
  }
  return text;
}
function copilotAssistantFollowups(text) {
  const markerIndex = text.lastIndexOf(copilotFollowupsMarker);
  if (markerIndex < 0) return { content: text, suggestions: [] };
  const content = text.slice(0, markerIndex).trimEnd();
  const metadata = text.slice(markerIndex).match(/^<!-- copilot-followups:\s*(\[[\s\S]*?\])\s*-->\s*$/);
  if (!metadata) return { content, suggestions: [] };
  try {
    const suggestions = JSON.parse(metadata[1]);
    if (!Array.isArray(suggestions)) return { content, suggestions: [] };
    const unique = [...new Set(suggestions
      .filter(item => typeof item === 'string')
      .map(item => item.trim())
      .filter(item => item && item.length <= 160))].slice(0, 3);
    return { content, suggestions: unique };
  } catch (error) {
    return { content, suggestions: [] };
  }
}
function renderCopilotAssistantResponse(body, text, final = false) {
  const result = final
    ? copilotAssistantFollowups(text)
    : { content: copilotAssistantVisibleText(text), suggestions: [] };
  renderCopilotMarkdown(body, result.content);
  if (!result.suggestions.length) return;
  const followups = h('div', 'copilot-followups-message');
  const list = h('div', 'copilot-followups');
  result.suggestions.forEach(suggestion => {
    const button = h('button', 'copilot-followup', suggestion);
    button.type = 'button';
    button.addEventListener('click', () => {
      submitCopilotMessage(suggestion);
    });
    list.append(button);
  });
  followups.append(list);
  const message = body.closest('.copilot-message');
  const messages = $('#copilotMessages');
  if (message && message.parentElement === messages) messages.insertBefore(followups, message.nextSibling);
  else body.append(followups);
}
function appendCopilotMarkdown(body, text) {
  if (!text) return;
  const segment = h('div', 'copilot-markdown-segment');
  renderCopilotAssistantResponse(segment, text, true);
  body.append(segment);
}
function appendCopilotUserText(body, text) {
  const pattern = /@visualize\b|@search\b|@memory\b|@mcp\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}/gi;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    body.append(document.createTextNode(text.slice(offset, match.index)));
    body.append(h('span', 'copilot-mention-badge', match[0]));
    offset = match.index + match[0].length;
  }
  body.append(document.createTextNode(text.slice(offset)));
}
function renderCopilotUserMessage(body, text) {
  const fences = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  let offset = 0;
  for (const match of text.matchAll(fences)) {
    appendCopilotUserText(body, text.slice(offset, match.index));
    const pre = h('pre');
    const code = h('code');
    const language = match[1].trim().split(/\s+/, 1)[0].toLowerCase();
    if (language && /^[a-zA-Z0-9_+#.-]{1,32}$/.test(language)) {
      code.classList.add('language-' + language);
    }
    code.textContent = match[2];
    pre.append(code);
    body.append(pre);
    offset = match.index + match[0].length;
  }
  appendCopilotUserText(body, text.slice(offset));
  enhanceCopilotCodeBlocks(body, { renderDiagrams: false });
}
function appendCopilotWebSources(body, sources, id) {
  body.replaceChildren();
  if (!Array.isArray(sources) || !sources.length) {
    body.append(h('div', 'copilot-note', 'Tidak ada situs yang berhasil diambil.'));
    return;
  }
  const row = h('div', 'copilot-web-sources');
  row.setAttribute('aria-label', 'Situs yang dikunjungi');
  if (id) row.dataset.webSearchId = id;
  sources.slice(0, 5).forEach(source => {
    if (!source || typeof source.url !== 'string' || typeof source.host !== 'string') return;
    let url;
    try { url = new URL(source.url); }
    catch { return; }
    if (!['http:', 'https:'].includes(url.protocol)) return;
    const pill = h('a', 'copilot-web-source');
    pill.href = url.href;
    pill.target = '_blank';
    pill.rel = 'noopener noreferrer';
    pill.title = (source.title || source.host) + '\n' + url.href;
    pill.setAttribute('aria-label', 'Situs: ' + source.host);
    if (typeof source.favicon === 'string' &&
        /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/i.test(source.favicon)) {
      const favicon = h('img', 'copilot-web-favicon');
      favicon.alt = '';
      favicon.loading = 'lazy';
      favicon.src = source.favicon;
      favicon.onerror = () => favicon.replaceWith(ic('language'));
      pill.append(favicon);
    } else {
      pill.append(ic('language'));
    }
    pill.append(h('span', null, source.host));
    row.append(pill);
  });
  if (row.childElementCount) body.append(row);
}
const copilotVisualizationIconPattern = /^[a-z][a-z0-9_]{0,47}$/;
const copilotVisualizationAnimations = new Set(['pulse', 'float', 'spin', 'bounce', 'glow', 'shimmer']);
function decorateCopilotVisualizationElement(node, element) {
  if (typeof element.id === 'string') node.dataset.vizKey = element.id;
  if (copilotVisualizationAnimations.has(element.animation)) {
    node.classList.add('copilot-visualization-motion-' + element.animation);
  }
  return node;
}
function isCopilotVisualizationIcon(name) {
  return typeof name === 'string' && copilotVisualizationIconPattern.test(name);
}
function updateCopilotQuizResult(card, result) {
  const quiz = [...card.querySelectorAll('.copilot-visualization-quiz')]
    .find(element => element.dataset.quizId === result.quizId);
  if (!quiz) return;
  quiz.dataset.submitted = 'true';
  $$('input, textarea, button.copilot-quiz-submit', quiz).forEach(element => { element.disabled = true; });
  (Array.isArray(result.answers) ? result.answers : []).forEach(answer => {
    if (answer.type === 'essay' && typeof answer.answer === 'string') {
      const input = [...quiz.querySelectorAll('textarea[data-question-id]')]
        .find(item => item.dataset.questionId === answer.questionId);
      if (input) input.value = answer.answer;
    } else if (answer.type === 'choice' && answer.answer && typeof answer.answer.id === 'string') {
      const input = [...quiz.querySelectorAll('input[type="radio"][data-question-id]')]
        .find(item => item.dataset.questionId === answer.questionId && item.value === answer.answer.id);
      if (input) input.checked = true;
    }
  });
  const box = $('.copilot-quiz-result', quiz);
  box.replaceChildren();
  if (typeof result.isCorrect === 'boolean') {
    box.append(h('strong', result.isCorrect ? 'correct' : 'incorrect',
      result.isCorrect ? 'jawaban lu benar' : 'jawaban yang benar: ' + result.correctOption));
    if (result.explanation) box.append(h('p', null, result.explanation));
  } else {
    const count = Array.isArray(result.answers) ? result.answers.length : 0;
    box.append(h('strong', null, 'jawaban terkirim · ' + count + ' pertanyaan siap direview'));
  }
  if (!result.recordKey) return;
  box.append(h('small', null, 'jawaban tersimpan di index database chat'));
  const ask = h('button', 'btn secondary copilot-quiz-ask', 'bahas hasil dengan Copilot');
  ask.type = 'button';
  ask.onclick = async () => {
    const sent = await submitCopilotMessage(
      'baca seluruh record quiz dari index_database dengan key "' + result.recordKey +
        '"; jika get mengembalikan hasMore, lanjutkan dengan nextOffset sampai record lengkap. ' +
        'review setiap jawaban berdasarkan kunci dan rubrik; beri skor per pertanyaan, total skor, alasan singkat, dan saran perbaikan. nilai essay berdasarkan makna, bukan kecocokan teks persis.',
      { clearInput: false }
    );
    if (sent) {
      ask.textContent = 'review diminta';
      ask.disabled = true;
    }
  };
  box.append(ask);
}
function updateCopilotInteractionResult(card, result) {
  const form = [...card.querySelectorAll('.copilot-visualization-form')]
    .find(element => element.dataset.formId === result.formId);
  if (!form) return;
  form.dataset.submitted = 'true';
  $$('input, textarea, button', form).forEach(element => { element.disabled = true; });
  const box = $('.copilot-interaction-result', form);
  box.replaceChildren();
  if (result.action === 'save_to_index') {
    box.append(h('strong', null, 'jawaban tersimpan di index database.'));
  } else if (result.action === 'send_and_save') {
    box.append(h('strong', null, 'jawaban dikirim ke chat dan tersimpan.'));
  } else {
    box.append(h('strong', null, 'jawaban dikirim ke chat.'));
  }
  if (result.recordKey) {
    box.append(h('small', null, 'copilot bisa membacanya saat lu minta · key: ' + result.recordKey));
  }
}
function getCopilotQuizQuestions(element) {
  if (Array.isArray(element.questions)) return element.questions;
  if (typeof element.question === 'string' && Array.isArray(element.options)) {
    return [{
      id: 'question-1',
      type: 'choice',
      question: element.question,
      options: element.options
    }];
  }
  return [];
}
function createCopilotQuizNode(card, element) {
  const quiz = h('section', 'copilot-visualization-quiz');
  quiz.dataset.quizId = element.id;
  if (element.title) quiz.append(h('strong', 'copilot-quiz-title', element.title));
  const questions = getCopilotQuizQuestions(element);
  questions.forEach((question, index) => {
    const block = h('fieldset', 'copilot-quiz-question-block');
    block.append(h('legend', 'copilot-quiz-question', (index + 1) + '. ' + question.question));
    if (question.type === 'essay') {
      const answer = h('textarea', 'copilot-quiz-essay');
      answer.dataset.questionId = question.id;
      answer.maxLength = 3000;
      answer.rows = 4;
      answer.placeholder = 'tulis jawaban lu di sini...';
      block.append(answer);
    } else {
      const options = h('div', 'copilot-quiz-options');
      const radioName = 'copilot-quiz-' + Math.random().toString(36).slice(2);
      (question.options || []).forEach(option => {
        const label = h('label', 'copilot-quiz-option');
        const input = h('input');
        input.type = 'radio';
        input.name = radioName;
        input.value = option.id;
        input.dataset.questionId = question.id;
        label.append(input, h('span', null, option.label));
        options.append(label);
      });
      block.append(options);
    }
    quiz.append(block);
  });
  const submit = h('button', 'btn copilot-quiz-submit', 'kirim semua jawaban');
  submit.type = 'button';
  const result = h('div', 'copilot-quiz-result');
  submit.onclick = async () => {
    const answers = questions.map(question => {
      if (question.type === 'essay') {
        const input = [...quiz.querySelectorAll('textarea[data-question-id]')]
          .find(item => item.dataset.questionId === question.id);
        return { questionId: question.id, text: input ? input.value : '' };
      }
      const selected = [...quiz.querySelectorAll('input[type="radio"]:checked')]
        .find(item => item.dataset.questionId === question.id);
      return { questionId: question.id, optionId: selected ? selected.value : '' };
    });
    if (answers.some(answer => !(answer.text ? answer.text.trim() : answer.optionId))) {
      result.replaceChildren(h('small', 'copilot-quiz-hint', 'jawab semua pertanyaan dulu.'));
      return;
    }
    if (!CP.active) return;
    submit.disabled = true;
    try {
      const response = await api(
        'POST',
        '/copilot/chats/' + encodeURIComponent(CP.active) +
          '/visualizations/' + encodeURIComponent(card.dataset.visualizationId) + '/quiz',
        { quizId: element.id, answers }
      );
      updateCopilotQuizResult(card, response.result);
      const ask = $('.copilot-quiz-ask', quiz);
      if (ask) ask.click();
    } catch (error) {
      toast(error.message || 'jawaban kuis gagal disimpan', 'err');
      submit.disabled = false;
    } finally {
      if (quiz.dataset.submitted !== 'true') submit.disabled = false;
    }
  };
  quiz.append(submit, result);
  return decorateCopilotVisualizationElement(quiz, element);
}
function createCopilotInteractionFormNode(card, element) {
  const form = h('section', 'copilot-visualization-form');
  form.dataset.formId = element.id;
  if (element.title) form.append(h('strong', 'copilot-interaction-title', element.title));
  if (element.description) form.append(h('p', 'copilot-interaction-description', element.description));
  const controls = [];
  (element.fields || []).forEach(field => {
    const block = h('fieldset', 'copilot-interaction-field');
    block.dataset.fieldId = field.id;
    if (field.type === 'single_choice' || field.type === 'multiple_choice') {
      block.append(h('legend', 'copilot-interaction-label', field.label || ''));
      const options = h('div', 'copilot-interaction-options');
      const inputType = field.type === 'single_choice' ? 'radio' : 'checkbox';
      const name = 'copilot-form-' + Math.random().toString(36).slice(2);
      (field.options || []).forEach(option => {
        const label = h('label', 'copilot-interaction-option');
        const input = h('input');
        input.type = inputType;
        input.name = name;
        input.value = option.id;
        input.required = inputType === 'radio' && field.required === true;
        label.append(input, h('span', null, option.label));
        options.append(label);
      });
      block.append(options);
    } else {
      const label = h('label', 'copilot-interaction-label', field.label || '');
      const input = h(field.type === 'textarea' ? 'textarea' : 'input', 'copilot-interaction-text');
      if (field.type === 'text') input.type = 'text';
      input.maxLength = Math.max(1, Math.min(3000, Number(field.maxLength) || 3000));
      input.required = field.required !== false;
      input.placeholder = field.placeholder || '';
      if (field.type === 'textarea') input.rows = 3;
      label.append(input);
      block.append(label);
    }
    controls.push({ field, block });
    form.append(block);
  });
  const buttons = h('div', 'copilot-interaction-buttons');
  const result = h('div', 'copilot-interaction-result');
  const resetFields = () => {
    controls.forEach(({ block }) => {
      $$('input, textarea', block).forEach(input => {
        if (input.type === 'radio' || input.type === 'checkbox') input.checked = false;
        else input.value = '';
      });
    });
    result.replaceChildren();
  };
  (element.buttons || []).forEach(action => {
    const button = h('button', 'btn' + (action.action === 'reset' ? ' secondary' : ''),
      action.label || 'kirim');
    button.type = 'button';
    button.classList.add('copilot-interaction-submit');
    button.onclick = async () => {
      if (action.action === 'reset') {
        resetFields();
        return;
      }
      if (form.dataset.submitted === 'true' || !CP.active || CP.busy || CP.uploadingFiles) return;
      const values = Object.create(null);
      controls.forEach(({ field, block }) => {
        if (field.type === 'text' || field.type === 'textarea') {
          values[field.id] = $('input, textarea', block).value;
        } else if (field.type === 'single_choice') {
          const selected = $('input[type="radio"]:checked', block);
          if (selected) values[field.id] = selected.value;
        } else {
          values[field.id] = $$('input[type="checkbox"]:checked', block).map(input => input.value);
        }
      });
      const chatId = CP.active;
      CP.busy = true;
      updateCopilotControls();
      button.disabled = true;
      result.replaceChildren();
      try {
        const response = await api(
          'POST',
          '/copilot/chats/' + encodeURIComponent(chatId) +
            '/visualizations/' + encodeURIComponent(card.dataset.visualizationId) +
            '/interactions/' + encodeURIComponent(element.id) + '/submit',
          { buttonId: action.id, values, timezoneOffset: new Date().getTimezoneOffset() }
        );
        updateCopilotInteractionResult(card, response.result || {});
        if (response.running) {
          const chat = CP.chats.find(item => item.id === chatId);
          if (chat) chat.running = true;
          updateCopilotControls();
          if (CP.active === chatId) await loadCopilotChat(chatId, { quiet: true });
        }
      } catch (error) {
        toast(error.message || 'jawaban interaksi gagal dikirim', 'err');
        button.disabled = false;
      } finally {
        CP.busy = false;
        updateCopilotControls();
      }
    };
    buttons.append(button);
  });
  form.append(buttons, result);
  return decorateCopilotVisualizationElement(form, element);
}
function copilotVisualizationAssetTicket(card, element) {
  if (!CP.active || !element.assetId || !card.dataset.visualizationId) {
    return Promise.reject(new Error('asset visualisasi tidak valid'));
  }
  return api(
    'POST',
    '/copilot/chats/' + encodeURIComponent(CP.active) +
      '/visualizations/' + encodeURIComponent(card.dataset.visualizationId) +
      '/assets/' + encodeURIComponent(element.assetId) + '/ticket',
    {}
  ).then(ticket => {
    let url;
    try { url = new URL(ticket.url, window.location.origin); }
    catch { throw new Error('url asset visualisasi tidak valid'); }
    if (url.origin !== window.location.origin || !/^\/dl\/[a-f0-9]{32}$/.test(url.pathname)) {
      throw new Error('url asset visualisasi tidak valid');
    }
    return { ...ticket, url: url.href };
  });
}
function copilotVisualizationNode(spec, id) {
  const card = h('section', 'copilot-visualization');
  if (id) card.dataset.visualizationId = id;
  const heading = h('div', 'copilot-visualization-heading');
  if (!spec || typeof spec.title !== 'string' || !Array.isArray(spec.elements) || spec.elements.length > 24) {
    card.append(h('div', 'copilot-visualization-pending', 'Visualisasi tidak dapat ditampilkan.'));
    return card;
  }
  if (isCopilotVisualizationIcon(spec.icon)) {
    heading.append(ic(spec.icon));
  }
  heading.append(h('strong', null, spec.title));
  card.append(heading);
  if (spec.description) card.append(h('p', 'copilot-visualization-description', spec.description));
  const content = h('div', 'copilot-visualization-content');
  let metricGrid = null;
  const tone = value => ['neutral', 'success', 'warning', 'danger', 'accent'].includes(value) ? value : 'accent';
  const icon = (parent, name) => {
    if (isCopilotVisualizationIcon(name)) parent.append(ic(name));
  };
  (spec.elements || []).forEach(element => {
    if (!element || typeof element !== 'object') return;
    if (element.type === 'metric') {
      if (!metricGrid) {
        metricGrid = h('div', 'copilot-visualization-metrics');
        content.append(metricGrid);
      }
      const metric = h('div', 'copilot-visualization-metric tone-' + tone(element.tone));
      if (typeof element.id === 'string') metric.dataset.vizKey = element.id;
      metric.dataset.unit = element.unit || '';
      const label = h('div', 'copilot-visualization-metric-label');
      icon(label, element.icon);
      label.append(h('span', null, element.label || ''));
      metric.append(label);
      const value = h('strong', 'copilot-visualization-metric-value', String(element.value ?? ''));
      value.append(document.createTextNode(element.unit || ''));
      metric.append(value);
      metricGrid.append(decorateCopilotVisualizationElement(metric, element));
      return;
    }
    metricGrid = null;
    if (element.type === 'heading') {
      content.append(decorateCopilotVisualizationElement(h('h4', 'copilot-visualization-section', element.text || ''), element));
    } else if (element.type === 'text') {
      const text = h(element.markdown ? 'div' : 'p',
        element.markdown ? 'copilot-visualization-markdown' : 'copilot-visualization-text');
      if (element.markdown) renderCopilotMarkdown(text, element.text || '');
      else text.textContent = element.text || '';
      content.append(decorateCopilotVisualizationElement(text, element));
    } else if (element.type === 'diagram') {
      content.append(decorateCopilotVisualizationElement(copilotDiagramNode(element.code || ''), element));
    } else if (element.type === 'svg') {
      content.append(decorateCopilotVisualizationElement(copilotSvgNode(element.code || ''), element));
    } else if (element.type === 'html_render') {
      content.append(decorateCopilotVisualizationElement(
        copilotHtmlRenderNode(element.html || '', element.height), element));
    } else if (element.type === 'rich_text') {
      const line = h('p', 'copilot-visualization-rich-text');
      (element.parts || []).forEach(part => {
        if (part.type === 'text') line.append(document.createTextNode(part.text || ''));
        else if (part.type === 'icon' && isCopilotVisualizationIcon(part.icon)) {
          const symbol = ic(part.icon);
          symbol.classList.add('copilot-visualization-inline-icon');
          symbol.setAttribute('aria-label', part.icon.replace(/_/g, ' '));
          line.append(symbol);
        }
      });
      content.append(decorateCopilotVisualizationElement(line, element));
    } else if (element.type === 'icon') {
      const item = h('div', 'copilot-visualization-icon');
      icon(item, element.icon);
      if (element.text) item.append(h('span', null, element.text));
      content.append(decorateCopilotVisualizationElement(item, element));
    } else if (element.type === 'motion') {
      const item = h('div', 'copilot-visualization-motion');
      icon(item, element.icon);
      if (element.text) item.append(h('span', null, element.text));
      content.append(decorateCopilotVisualizationElement(item, element));
    } else if (element.type === 'divider') {
      content.append(decorateCopilotVisualizationElement(h('div', 'copilot-visualization-divider'), element));
    } else if (element.type === 'progress') {
      const row = h('div', 'copilot-visualization-progress');
      if (typeof element.id === 'string') row.dataset.vizKey = element.id;
      row.dataset.max = String(element.max ?? 100);
      row.dataset.unit = element.unit || '';
      const label = h('div', 'copilot-visualization-row');
      label.append(h('span', null, element.label || ''));
      const valueLabel = h('span', 'copilot-visualization-progress-value',
        String(element.value ?? 0) + (element.unit || '') + ' / ' + String(element.max ?? 100) + (element.unit || ''));
      label.append(valueLabel);
      const track = h('div', 'copilot-visualization-track');
      const fill = h('div', 'copilot-visualization-fill tone-' + tone(element.tone));
      const max = Number(element.max) > 0 ? Number(element.max) : 100;
      fill.style.width = Math.max(0, Math.min(100, Number(element.value) / max * 100)) + '%';
      track.append(fill);
      row.append(label, track);
      content.append(decorateCopilotVisualizationElement(row, element));
    } else if (element.type === 'status') {
      const row = h('div', 'copilot-visualization-status');
      const label = h('span', 'copilot-visualization-status-label');
      icon(label, element.icon);
      label.append(h('span', null, element.label || ''));
      row.append(label, h('span', 'copilot-visualization-badge tone-' + tone(element.tone), element.value || ''));
      content.append(decorateCopilotVisualizationElement(row, element));
    } else if (element.type === 'chart' && Array.isArray(element.labels) && Array.isArray(element.values)) {
      const chart = h('div', 'copilot-visualization-chart');
      chart.append(h('h4', 'copilot-visualization-section', element.title || 'Grafik'));
      const max = Math.max(1, ...element.values.map(value => Number(value) || 0));
      element.labels.slice(0, 12).forEach((labelText, index) => {
        const row = h('div', 'copilot-visualization-chart-row');
        const details = h('div', 'copilot-visualization-row');
        details.append(h('span', null, String(labelText)), h('span', null, String(element.values[index] ?? '')));
        const track = h('div', 'copilot-visualization-track');
        const fill = h('div', 'copilot-visualization-fill tone-' + tone(element.tone));
        fill.style.width = Math.max(0, Math.min(100, Number(element.values[index]) / max * 100)) + '%';
        track.append(fill);
        row.append(details, track);
        chart.append(row);
      });
      content.append(decorateCopilotVisualizationElement(chart, element));
    } else if (element.type === 'pie' && Array.isArray(element.labels) && Array.isArray(element.values)) {
      const layout = h('div', 'copilot-visualization-pie-layout');
      const colors = ['#4f8cff', '#42b883', '#ffb547', '#f16b7a', '#9b7cf6', '#32b7c9', '#ec77c0', '#8e9aa8'];
      const total = element.values.reduce((sum, value) => sum + Number(value || 0), 0);
      let start = 0;
      const segments = element.values.map((value, index) => {
        const end = start + Number(value || 0) / total * 100;
        const segment = colors[index % colors.length] + ' ' + start + '% ' + end + '%';
        start = end;
        return segment;
      });
      const pie = h('div', 'copilot-visualization-pie');
      pie.style.background = 'conic-gradient(' + segments.join(', ') + ')';
      pie.setAttribute('role', 'img');
      pie.setAttribute('aria-label', element.title || 'pie chart');
      const legend = h('div', 'copilot-visualization-pie-legend');
      element.labels.forEach((label, index) => {
        const item = h('div', 'copilot-visualization-pie-item');
        const swatch = h('span', 'copilot-visualization-pie-swatch');
        swatch.style.backgroundColor = colors[index % colors.length];
        item.append(swatch, h('span', null, String(label)), h('strong', null, String(element.values[index])));
        legend.append(item);
      });
      layout.append(pie, legend);
      content.append(h('h4', 'copilot-visualization-section', element.title || 'Pie chart'), decorateCopilotVisualizationElement(layout, element));
    } else if (element.type === 'quiz') {
      content.append(createCopilotQuizNode(card, element));
    } else if (element.type === 'form') {
      content.append(createCopilotInteractionFormNode(card, element));
    } else if (element.type === 'button') {
      const button = h('button', 'btn copilot-visualization-button', element.label || 'aksi');
      button.type = 'button';
      button.onclick = () => {
        if (element.action === 'toggle') {
          const target = [...card.querySelectorAll('[data-viz-key]')]
            .find(item => item.dataset.vizKey === element.target);
          if (!target) return;
          target.hidden = !target.hidden;
          button.setAttribute('aria-expanded', String(!target.hidden));
        } else if (element.action === 'send_to_ai') {
          submitCopilotMessage(element.message, { clearInput: false });
        }
      };
      content.append(decorateCopilotVisualizationElement(button, element));
    } else if (element.type === 'download') {
      const link = h('button', 'btn secondary copilot-visualization-download');
      link.type = 'button';
      link.append(ic('download'), h('span', null, element.label || 'unduh file'));
      if (element.fileName) link.title = element.fileName;
      link.onclick = async () => {
        link.disabled = true;
        try {
          const ticket = await copilotVisualizationAssetTicket(card, element);
          const anchor = document.createElement('a');
          anchor.href = ticket.url;
          if (element.fileName) anchor.download = element.fileName;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        } catch (error) {
          toast(error.message || 'file visualisasi gagal diunduh', 'err');
          link.disabled = false;
        }
      };
      content.append(decorateCopilotVisualizationElement(link, element));
    } else if (element.type === 'media') {
      const figure = h('figure', 'copilot-visualization-media');
      const height = Math.max(80, Math.min(700, Number(element.height) || 320)) + 'px';
      if (element.mode === 'wallpaper' && typeof element.mediaType === 'string' &&
          element.mediaType.startsWith('image/')) {
        const wallpaper = h('div', 'copilot-visualization-wallpaper fit-' +
          (element.fit === 'cover' ? 'cover' : 'contain'));
        wallpaper.style.height = height;
        wallpaper.setAttribute('role', 'img');
        wallpaper.setAttribute('aria-label', element.alt || element.caption || 'visualisasi wallpaper');
        if (element.overlayText) wallpaper.append(h('span', null, element.overlayText));
        figure.append(wallpaper);
        copilotVisualizationAssetTicket(card, element)
          .then(ticket => { wallpaper.style.backgroundImage = 'url("' + ticket.url + '")'; })
          .catch(error => {
            wallpaper.replaceChildren(h('span', 'copilot-visualization-pending',
              error.message || 'media visualisasi gagal dimuat.'));
          });
      } else {
        let media;
        if (typeof element.mediaType === 'string' && element.mediaType.startsWith('image/')) {
          media = h('img');
          media.alt = element.alt || '';
          media.loading = 'lazy';
        } else if (typeof element.mediaType === 'string' && element.mediaType.startsWith('video/')) {
          media = h('video');
          media.controls = true;
          media.preload = 'metadata';
          media.playsInline = true;
        } else {
          figure.append(h('div', 'copilot-visualization-pending', 'format media tidak didukung.'));
        }
        if (media) {
          media.className = 'copilot-visualization-media-content fit-' +
            (element.fit === 'cover' ? 'cover' : 'contain');
          media.style.height = height;
          media.style.maxHeight = height;
          media.addEventListener('error', () => toast('media visualisasi gagal dimuat', 'err'), { once: true });
          figure.append(media);
          copilotVisualizationAssetTicket(card, element)
            .then(ticket => { media.src = ticket.url; })
            .catch(error => {
              media.remove();
              figure.append(h('div', 'copilot-visualization-pending',
                error.message || 'media visualisasi gagal dimuat.'));
            });
        }
      }
      if (element.caption) figure.append(h('figcaption', null, element.caption));
      content.append(decorateCopilotVisualizationElement(figure, element));
    } else if (element.type === 'range') {
      const control = h('label', 'copilot-visualization-range');
      const row = h('span', 'copilot-visualization-row');
      row.append(h('span', null, element.label || ''));
      const output = h('output', null, String(element.value ?? 0) + (element.unit || ''));
      row.append(output);
      const input = h('input', 'copilot-visualization-range-input');
      input.type = 'range';
      input.min = String(element.min ?? 0);
      input.max = String(element.max ?? 100);
      input.step = String(element.step ?? 1);
      input.value = String(element.value ?? 0);
      input.setAttribute('aria-label', element.label || 'Kontrol visualisasi');
      input.addEventListener('input', () => {
        output.textContent = input.value + (element.unit || '');
        if (!element.target) return;
        const target = [...card.querySelectorAll('[data-viz-key]')]
          .find(item => item.dataset.vizKey === element.target);
        if (!target) return;
        if (target.classList.contains('copilot-visualization-metric')) {
          const value = $('.copilot-visualization-metric-value', target);
          if (value) value.textContent = input.value + (target.dataset.unit || '');
        } else if (target.classList.contains('copilot-visualization-progress')) {
          const value = $('.copilot-visualization-progress-value', target);
          const fill = $('.copilot-visualization-fill', target);
          const max = Number(target.dataset.max);
          if (value) value.textContent = input.value + (target.dataset.unit || '') + ' / ' + max + (target.dataset.unit || '');
          if (fill && max > 0) fill.style.width = Math.max(0, Math.min(100, Number(input.value) / max * 100)) + '%';
        }
      });
      control.append(row, input);
      content.append(decorateCopilotVisualizationElement(control, element));
    } else {
      content.append(h('div', 'copilot-visualization-pending',
        'Elemen visualisasi tidak dikenal oleh versi panel ini. Muat ulang halaman untuk memperbarui renderer.'));
    }
  });
  card.append(content);
  return card;
}
function ensureCopilotAssistantSegment() {
  if (!CP.assistantNode) CP.assistantNode = copilotMessage('assistant', '');
  if (CP.assistantNode.classList.contains('copilot-typing')) {
    CP.assistantNode.classList.remove('copilot-typing');
    CP.assistantNode.replaceChildren();
  }
  if (!CP.assistantSegment) {
    CP.assistantSegment = h('div', 'copilot-markdown-segment');
    CP.assistantNode.append(CP.assistantSegment);
    CP.assistantText = '';
  }
  return CP.assistantSegment;
}
function copilotDateKey(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}
function copilotDateLabel(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (copilotDateKey(timestamp) === copilotDateKey(today.getTime())) return 'Hari ini';
  if (copilotDateKey(timestamp) === copilotDateKey(yesterday.getTime())) return 'Kemarin';
  return date.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
}
function ensureCopilotDateSeparator(timestamp) {
  const box = $('#copilotMessages');
  if (!box || !timestamp) return;
  const label = copilotDateLabel(timestamp);
  const key = copilotDateKey(timestamp);
  if (!label || !key) return;
  const lastKey = box.dataset.lastCopilotDate;
  if (lastKey === key) return;
  box.dataset.lastCopilotDate = key;
  box.append(h('div', 'copilot-date-separator', label));
}
function copilotTimeLabel(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false }).replace(/\./g, '.');
}
async function copyCopilotText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
  } else {
    const textarea = h('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.append(textarea);
    textarea.select();
    if (!document.execCommand('copy')) throw new Error('Teks gagal disalin');
    textarea.remove();
  }
  toast('Teks disalin');
}
async function shareCopilotText(text) {
  try {
    if (navigator.share) await navigator.share({ text });
    else await copyCopilotText(text);
  } catch (error) {
    if (error && error.name !== 'AbortError') toast(error.message || 'Pesan gagal dibagikan', 'err');
  }
}
function openCopilotMessageActions(row, rawText) {
  const text = typeof rawText === 'string' ? rawText : '';
  if (!text) return;
  sheet(null, [
    { label: 'Salin teks', icon: 'content_copy', fn: () => copyCopilotText(text).catch(error => toast(error.message || 'Teks gagal disalin', 'err')) },
    { label: 'Bagikan', icon: 'share', fn: () => shareCopilotText(text) }
  ], { cancel: 'Batal' });
}
function attachCopilotMessageActions(row, rawText) {
  let timer = null;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let pointerId = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    pointerId = null;
  };
  row.addEventListener('pointerdown', event => {
    if (event.target.closest('button, a, input, textarea, details, .copilot-visualization')) return;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    pointerId = event.pointerId;
    if (event.pointerType === 'touch') event.preventDefault();
    try { row.setPointerCapture(event.pointerId); } catch (error) {}
    timer = setTimeout(() => {
      timer = null;
      if (!moved) {
        if (navigator.vibrate) navigator.vibrate(20);
        openCopilotMessageActions(row, row.dataset.rawText || rawText);
      }
    }, 650);
  });
  row.addEventListener('pointermove', event => {
    if (pointerId !== null && event.pointerId !== pointerId) return;
    if (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10) {
      moved = true;
      cancel();
    }
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(type => row.addEventListener(type, cancel));
  row.addEventListener('contextmenu', event => {
    event.preventDefault();
    openCopilotMessageActions(row, row.dataset.rawText || rawText);
  });
}
function renderCopilotInteractionMessage(body, interaction) {
  const card = h('section', 'copilot-interaction-message');
  if (interaction && typeof interaction.title === 'string' && interaction.title) {
    card.append(h('strong', 'copilot-interaction-message-title', interaction.title));
  }
  const answers = Array.isArray(interaction && interaction.answers) ? interaction.answers : [];
  answers.forEach(answer => {
    if (!answer || typeof answer.label !== 'string') return;
    const row = h('div', 'copilot-interaction-message-answer');
    row.append(h('span', 'copilot-interaction-message-label', answer.label));
    const value = answer.type === 'single_choice'
      ? answer.value && answer.value.label
      : answer.type === 'multiple_choice' && Array.isArray(answer.value)
        ? answer.value.map(option => typeof option === 'string' ? option : option && option.label)
          .filter(label => typeof label === 'string').join(', ')
        : answer.value;
    row.append(h('span', 'copilot-interaction-message-value',
      typeof value === 'string' && value ? value : '(kosong)'));
    card.append(row);
  });
  body.append(card);
}
function parseLegacyInteractionMessage(text) {
  const match = /^jawaban dari panel interaktif "([^"]+)":\s*(\[[\s\S]*\])$/.exec(text || '');
  if (!match) return null;
  try {
    const answers = JSON.parse(match[2]);
    if (!Array.isArray(answers) || !answers.length ||
        answers.some(answer => !answer || typeof answer.field !== 'string' ||
          !(typeof answer.answer === 'string' ||
            (Array.isArray(answer.answer) && answer.answer.every(value => typeof value === 'string'))))) {
      return null;
    }
    return {
      title: match[1],
      answers: answers.map((answer, index) => ({
        id: 'legacy-' + index,
        label: answer.field,
        type: Array.isArray(answer.answer) ? 'multiple_choice' : 'text',
        value: answer.answer
      }))
    };
  } catch {
    return null;
  }
}
function copilotMessage(role, text, timestamp, files, interaction) {
  const at = timestamp || Date.now();
  ensureCopilotDateSeparator(at);
  const row = h('div', 'copilot-message ' + role);
  row.dataset.rawText = typeof text === 'string' ? text : '';
  row.append(h('div', 'copilot-role', role === 'user' ? 'Kamu' : 'Copilot'));
  const body = h('div', 'copilot-message-body' + (role === 'assistant' ? '' : ' plain'));
  row.append(body);
  if (role === 'user') renderCopilotMessageFiles(row, files);
  const time = h('time', 'copilot-message-time', copilotTimeLabel(at));
  time.dateTime = new Date(at).toISOString();
  row.append(time);
  attachCopilotMessageActions(row, typeof text === 'string' ? text : '');
  $('#copilotMessages').append(row);
  if (role === 'assistant') renderCopilotAssistantResponse(body, text || '', true);
  else if (role === 'user' && interaction) renderCopilotInteractionMessage(body, interaction);
  else renderCopilotUserMessage(body, text || '');
  copilotScroll();
  return body;
}
function markCopilotMessageInterrupted(row) {
  if (!row || row.querySelector('.copilot-interrupted-label')) return;
  row.classList.add('interrupted');
  const label = h('div', 'copilot-interrupted-label', 'jawaban dihentikan oleh kamu');
  const time = $('.copilot-message-time', row);
  if (time) row.insertBefore(label, time);
  else row.append(label);
}
function copilotTyping() {
  if (CP.assistantNode) return;
  const body = copilotMessage('assistant', '', Date.now());
  body.classList.add('copilot-typing');
  const dots = h('span', 'copilot-typing-dots');
  dots.setAttribute('role', 'status');
  dots.setAttribute('aria-label', 'Copilot sedang mengetik');
  for (let i = 0; i < 3; i++) dots.append(h('i'));
  body.append(dots);
  CP.assistantNode = body;
  CP.assistantText = '';
  CP.assistantSegment = null;
}
function clearCopilotTyping() {
  if (!CP.assistantNode || !CP.assistantNode.classList.contains('copilot-typing')) return;
  CP.assistantNode.closest('.copilot-message')?.remove();
  CP.assistantNode = null;
  CP.assistantText = '';
  CP.assistantSegment = null;
}
function copilotActivity(id, label) {
  let node = id && CP.activities.get(id);
  if (node) {
    if (label) {
      $('.copilot-command-state', node).textContent = label;
      $('.copilot-command-inline', node).textContent = '';
      CP.commandStates.set(id, label);
      updateCopilotWorkSummary();
    }
    return node;
  }
  node = h('details', 'copilot-command-drawer copilot-tool-drawer');
  const summary = h('summary', 'copilot-command-summary');
  summary.append(ic('extension'));
  summary.append(h('span', 'copilot-command-state', label || 'Aktivitas Copilot'));
  summary.append(h('code', 'copilot-command-inline'));
  summary.append(ic('expand_more', 'copilot-command-chevron'));
  const body = h('div', 'copilot-command-body');
  body.append(h('div', 'copilot-command-meta'));
  body.append(h('pre', 'copilot-activity-details copilot-tool-args'));
  body.append(h('div', 'copilot-tool-result'));
  node.append(summary, body);
  copilotWorkDrawer();
  CP.workList.append(node);
  if (id) {
    CP.activities.set(id, node);
    node.dataset.activityId = id;
  }
  if (label) {
    CP.commandStates.set(id, label);
    updateCopilotWorkSummary();
  }
  copilotScroll();
  return node;
}
function copilotActivityText(node) {
  return $('.copilot-activity-details', node);
}
function renderCopilotToolResult(node, result, error, toolName) {
  const box = $('.copilot-tool-result', node);
  if (!box) return;
  box.replaceChildren();
  let renderedDiscovery = false;
  if (toolName === 'find_mcp_tools') {
    const text = (result && result.contents || [])
      .filter(block => block.type === 'text')
      .map(block => block.text || '')
      .join('\n');
    try {
      const discovery = JSON.parse(text);
      if (Array.isArray(discovery.matches)) {
        renderedDiscovery = true;
        if (!discovery.matches.length) {
          box.append(h('div', 'copilot-note', 'Tidak ada tool MCP yang cocok.'));
        }
        discovery.matches.forEach(match => {
          if (!match || typeof match.serverName !== 'string' || typeof match.toolName !== 'string') return;
          const item = h('div', 'copilot-mcp-discovery-match');
          const title = h('div', 'copilot-mcp-discovery-title');
          title.append(h('code', null, match.toolName), h('span', null, 'di'), h('strong', null, match.serverName));
          item.append(title);
          if (typeof match.description === 'string' && match.description) {
            item.append(h('p', null, match.description));
          }
          const connection = match.serverStatus === 'connected'
            ? 'tersambung'
            : 'status konektor: ' + (match.serverStatus || 'unknown');
          const approval = match.requireApproval === false
            ? 'konfirmasi dilewati hanya untuk panggilan read-only'
            : 'perlu konfirmasi';
          item.append(h('small', null, connection + ' · ' + approval));
          box.append(item);
        });
      }
    } catch {}
  }
  if (!renderedDiscovery) {
    for (const block of (result && result.contents || [])) {
      if (block.type === 'text' && block.text) {
        box.append(h('pre', 'copilot-tool-result-text', block.text));
      } else if (block.type === 'image' && block.data && /^[A-Za-z0-9+/]+={0,2}$/.test(block.data) &&
          /^image\/(?:png|jpeg|gif|webp)$/i.test(block.mimeType || '')) {
        const image = h('img', 'copilot-tool-result-image');
        image.alt = 'Gambar dari hasil tool';
        image.loading = 'lazy';
        image.src = 'data:' + block.mimeType + ';base64,' + block.data;
        box.append(image);
      }
    }
  }
  if (error) box.append(h('pre', 'copilot-tool-result-error', error));
  if (!box.childNodes.length) box.append(h('div', 'copilot-note', 'Tool selesai tanpa hasil yang bisa ditampilkan.'));
}
function copilotWorkDrawer() {
  if (CP.workDrawer && CP.workDrawer.isConnected) return CP.workDrawer;
  const drawer = h('details', 'copilot-work-drawer');
  const summary = h('summary', 'copilot-work-summary');
  summary.append(ic('bolt'), h('strong', 'copilot-work-title', 'Aktivitas Copilot'));
  summary.append(h('span', 'copilot-work-count'));
  summary.append(ic('expand_more', 'copilot-work-chevron'));
  const list = h('div', 'copilot-work-items');
  drawer.append(summary, list);
  const messages = $('#copilotMessages');
  const assistantRow = CP.assistantNode && CP.assistantNode.closest('.copilot-message');
  if (assistantRow && assistantRow.parentElement === messages) messages.insertBefore(drawer, assistantRow);
  else messages.append(drawer);
  CP.workDrawer = drawer;
  CP.workList = list;
  return drawer;
}
function updateCopilotWorkSummary() {
  if (!CP.workDrawer || !CP.workList) return;
  const states = [...CP.commandStates.values()];
  const running = states.filter(state =>
    state === 'Berjalan' || state === 'Menyiapkan command' || state === 'Menunggu persetujuan' ||
    state === 'Mencari tool MCP' || state === 'Mencari web'
  ).length;
  const failed = states.some(state => state.startsWith('Gagal') || /^Kode [^0]/.test(state));
  $('.copilot-work-title', CP.workDrawer).textContent = running
    ? 'Copilot sedang bekerja'
    : (failed ? 'Copilot menyelesaikan aktivitas dengan error' : 'Copilot menyelesaikan aktivitas');
  $('.copilot-work-count', CP.workDrawer).textContent = states.length + ' aktivitas';
}
function copilotCommandActivity(id, label, command, cwd) {
  let node = id && CP.activities.get(id);
  if (!node || !node.classList.contains('copilot-command-drawer')) {
    if (node) node.remove();
    node = h('details', 'copilot-command-drawer');
    const summary = h('summary', 'copilot-command-summary');
    summary.append(h('span', 'ms', 'terminal'));
    summary.append(h('span', 'copilot-command-state', label || 'Command'));
    summary.append(h('code', 'copilot-command-inline'));
    summary.append(h('span', 'ms copilot-command-chevron', 'expand_more'));
    const body = h('div', 'copilot-command-body');
    body.append(h('div', 'copilot-command-meta'));
    body.append(h('pre', 'copilot-command-full'));
    body.append(h('pre', 'copilot-command-output'));
    node.append(summary, body);
    copilotWorkDrawer();
    CP.workList.append(node);
    if (id) {
      CP.activities.set(id, node);
      node.dataset.activityId = id;
      node.addEventListener('toggle', () => {
        if (!CP.active || !node.dataset.activityId) return;
        const key = 'vpsacc_copilot_command_open_' + encodeURIComponent(CP.active) + '_' + encodeURIComponent(node.dataset.activityId);
        LS.set(key, node.open ? '1' : '0');
      });
      const key = 'vpsacc_copilot_command_open_' + encodeURIComponent(CP.active || '') + '_' + encodeURIComponent(id);
      node.open = LS.get(key, '0') === '1';
    }
    copilotScroll();
  }
  if (label) {
    $('.copilot-command-state', node).textContent = label;
    CP.commandStates.set(id, label);
    updateCopilotWorkSummary();
  }
  if (typeof command === 'string') {
    $('.copilot-command-inline', node).textContent = command || 'Command';
    $('.copilot-command-full', node).textContent = command ? '$ ' + command : '';
  }
  if (typeof cwd === 'string' && cwd) {
    const meta = $('.copilot-command-meta', node);
    meta.textContent = 'Di: ' + cwd;
    const full = $('.copilot-command-full', node);
    if (full.textContent) full.textContent += '\nDi: ' + cwd;
  }
  return node;
}
function appendCopilotCommandOutput(node, text) {
  const output = $('.copilot-command-output', node);
  const stick = node.open && output.scrollTop + output.clientHeight >= output.scrollHeight - 24;
  output.textContent = (output.textContent + (text || '')).slice(-24000);
  if (stick) output.scrollTop = output.scrollHeight;
}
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
function updateCopilotControls() {
  const chat = CP.chats.find(x => x.id === CP.active);
  $('#copilotTitle').textContent = chat ? chat.title || 'Chat baru' : 'Pilih atau buat chat';
  const chatOpen = CP.screen === 'chat' && !!chat;
  const isRunning = !!chat?.running;
  const isStopping = !!chat?.stopping || CP.stoppingChatId === CP.active;
  const send = $('#copilotSend');
  $('#copilotDelete').disabled = !chatOpen || CP.busy || CP.uploadingFiles || !!chat?.running;
  $('#copilotInput').disabled = !chatOpen || !CP.authenticated || CP.busy || !!chat?.running;
  send.classList.toggle('stopping', isRunning);
  send.title = isRunning ? (isStopping ? 'Menghentikan respons…' : 'Hentikan respons') : 'Kirim';
  send.setAttribute('aria-label', send.title);
  $('.ms', send).textContent = isRunning ? 'stop_circle' : 'send';
  send.disabled = isRunning
    ? !chatOpen || !CP.authenticated || isStopping
    : $('#copilotInput').disabled || CP.uploadingFiles;
  $('#copilotPlus').disabled = !chatOpen || !CP.authenticated || CP.loading || CP.busy ||
    CP.uploadingFiles || !!chat?.running;
  $('#copilotNew').disabled = !CP.authenticated || CP.busy || CP.uploadingFiles || !!CP.loading;
  $('#copilotLogin').disabled = !!CP.loading || CP.loginStarting || !!CP.loginJobId;
  $('#copilotLogin').classList.toggle('hidden', CP.authenticated);
  const allowAll = CP.settings && CP.settings.approvalMode === 'allowAll';
  const scopeText = CP.scope ? 'Scope ' + CP.scope : '';
  $('#copilotScope').textContent = allowAll
    ? (scopeText ? scopeText + ' · semua tool' : 'semua tool aktif')
    : scopeText;
  $('#copilotScope').classList.toggle('full', CP.scope === '/' || allowAll);
  $('#copilotScope').title = allowAll
    ? 'Mode izinkan semua tool aktif: shell dan MCP jalan tanpa konfirmasi'
    : (CP.scope ? 'Scope filesystem: ' + CP.scope : '');
}
async function openCopilotSettings() {
  showCopilotScreen('settings');
  const content = $('#copilotSettingsContent');
  content.replaceChildren(h('div', 'copilot-settings-loading', 'Memuat pengaturan…'));
  try {
    const result = await api('GET', '/copilot/settings');
    const settings = result.settings;
    const form = h('div', 'copilot-settings-form');
    const navigationSection = h('section', 'copilot-settings-section');
    navigationSection.append(h('h2', 'copilot-settings-section-title', 'Tampilan dan navigasi'));
    const toggleField = (title, description, checked) => {
      const field = h('label', 'copilot-setting-toggle');
      const copy = h('span', 'copilot-setting-toggle-copy');
      copy.append(h('strong', null, title), h('small', null, description));
      const input = h('input', 'copilot-setting-toggle-input');
      input.type = 'checkbox';
      input.checked = checked;
      field.append(copy, input);
      return { field, input };
    };
    const autoOpen = toggleField(
      'Otomatis masuk obrolan terakhir',
      'Saat tab Copilot dibuka, langsung lanjutkan chat terakhir.',
      CP.autoOpenLastChat
    );
    const hideTabMenu = toggleField(
      'Sembunyikan tab menu di Copilot',
      'Sembunyikan navigasi utama selama di Copilot. Untuk pindah tab, kembali ke beranda dan buka menu hamburger.',
      CP.hideTabMenu
    );
    navigationSection.append(autoOpen.field, hideTabMenu.field);
    const privacySection = h('section', 'copilot-settings-section');
    privacySection.append(h('h2', 'copilot-settings-section-title', 'Privasi · Beta'));
    const timeContext = toggleField(
      'Time Context',
      'Kirim tanggal, jam, menit, dan jeda percakapan ke AI. Hanya berlaku untuk chat baru. Tidak mencakup lokasi atau nama kota.',
      !!settings.timeContext
    );
    privacySection.append(timeContext.field);
    const behaviorSection = h('section', 'copilot-settings-section');
    behaviorSection.append(h('h2', 'copilot-settings-section-title', 'Perilaku Copilot'));
    const hint = h('div', 'copilot-settings-hint',
      'Auto read-only MCP hanya berlaku untuk tools yang diizinkan dan ditandai read-only oleh runtime. Command preset aktif memakai executable dan argumen tetap di dalam scope; run_command bebas dan operasi MCP mutating/unknown tetap meminta izin. Preset checks menjalankan kode tes repo, jadi aktifkan hanya untuk repo tepercaya.');
    const activeCommandProfiles = new Set(
      Array.isArray(settings.autoCommandProfiles) ? settings.autoCommandProfiles : ['inspection']
    );
    const autoInspection = toggleField(
      'Preset inspection',
      'Izinkan perintah inspeksi tetap, termasuk git status dan git diff --stat, tanpa konfirmasi.',
      activeCommandProfiles.has('inspection')
    );
    const autoChecks = toggleField(
      'Preset checks',
      'Izinkan node --test di direktori kerja yang dipilih, tanpa konfirmasi.',
      activeCommandProfiles.has('checks')
    );
    const selectField = (label, current, options) => {
      const field = h('label', 'copilot-setting-field');
      field.append(h('span', 'copilot-setting-label', label));
      const select = h('select', 'copilot-setting-select');
      options.forEach(([value, name]) => {
        const option = h('option', null, name);
        option.value = value;
        select.append(option);
      });
      select.value = current;
      field.append(select);
      return { field, select };
    };
    const language = selectField('Bahasa jawaban', settings.language, [
      ['auto', 'Ikuti bahasa chat'],
      ['id', 'Bahasa Indonesia'],
      ['en', 'English']
    ]);
    const verbosity = selectField('Panjang jawaban', settings.verbosity, [
      ['concise', 'Ringkas'],
      ['balanced', 'Seimbang'],
      ['detailed', 'Rinci']
    ]);
    const approvalMode = selectField('Mode persetujuan tool', settings.approvalMode || 'manual', [
      ['manual', 'Manual · selalu minta izin'],
      ['readOnly', 'Otomatis baca saja · tool yang diizinkan'],
      ['allowAll', 'Izinkan semua tool · tanpa konfirmasi (berisiko)']
    ]);
    const customLabel = h('label', 'copilot-setting-field');
    customLabel.append(h('span', 'copilot-setting-label', 'Prompt tambahan (system prompt)'));
    const instructions = h('textarea', 'copilot-setting-instructions');
    instructions.rows = 8;
    instructions.maxLength = 12000;
    instructions.placeholder = 'Contoh: utamakan langkah praktis, gunakan Bahasa Indonesia, dan jelaskan perubahan file secara singkat.';
    instructions.value = settings.instructions || '';
    customLabel.append(instructions);
    const save = h('button', 'btn copilot-settings-save', 'Simpan pengaturan');
    save.type = 'button';
    behaviorSection.append(
      hint, language.field, verbosity.field, approvalMode.field,
      autoInspection.field, autoChecks.field, customLabel
    );
    form.append(navigationSection, privacySection, behaviorSection, save);
    content.replaceChildren(form);
    save.onclick = async () => {
      save.disabled = true;
      try {
        const nextMode = approvalMode.select.value;
        if (nextMode === 'allowAll' && (settings.approvalMode || 'manual') !== 'allowAll') {
          const ok = await confirmD(
            'Aktifkan izinkan semua tool?',
            'Mode ini mengizinkan Copilot menjalankan perintah shell, menulis/menghapus file, dan memanggil semua tool MCP tanpa meminta izin lagi. Risiko tinggi. Hanya aktifkan jika kamu memahami risikonya.',
            'Ya, aktifkan',
            true
          );
          if (!ok) {
            approvalMode.select.value = settings.approvalMode || 'manual';
            save.disabled = false;
            return;
          }
        }
        const updated = await api('PUT', '/copilot/settings', {
          language: language.select.value,
          verbosity: verbosity.select.value,
          instructions: instructions.value,
          approvalMode: nextMode,
          timeContext: timeContext.input.checked,
          autoCommandProfiles: [
            ...(autoInspection.input.checked ? ['inspection'] : []),
            ...(autoChecks.input.checked ? ['checks'] : [])
          ]
        });
        CP.settings = updated.settings;
        CP.autoOpenLastChat = autoOpen.input.checked;
        CP.hideTabMenu = hideTabMenu.input.checked;
        LS.set('vpsacc_copilot_auto_open_last', CP.autoOpenLastChat ? '1' : '0');
        LS.set('vpsacc_copilot_hide_tab_menu', CP.hideTabMenu ? '1' : '0');
        chrome();
        updateCopilotControls();
        showCopilotScreen('settings');
        toast('Pengaturan Copilot disimpan');
      } catch (e) {
        toast(e.message || 'Pengaturan Copilot gagal disimpan', 'err');
      } finally {
        save.disabled = false;
      }
    };
  } catch (e) {
    content.replaceChildren(h('div', 'copilot-settings-error',
      e.message || 'Pengaturan Copilot gagal dibuka. Coba muat ulang halaman.'));
    toast(e.message || 'Pengaturan Copilot gagal dibuka', 'err');
  }
}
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

async function newCopilotChat() {
  try {
    const chat = await api('POST', '/copilot/chats', {});
    setActiveCopilotChat(chat.id);
    CP.chats.unshift({ id: chat.id, title: chat.title || 'Chat baru', updatedAt: Date.now(), running: false });
    renderCopilotChats();
    await loadCopilotChat(chat.id);
  } catch (e) {
    toast(e.message || 'Chat baru gagal dibuat', 'err');
  }
}
async function submitCopilotMessage(message, options = {}) {
  const input = $('#copilotInput');
  const fileIds = Array.isArray(options.fileIds) ? options.fileIds : [];
  if ((!message && !fileIds.length) || !CP.active || CP.busy || CP.uploadingFiles) return false;
  const chatId = CP.active;
  hideCopilotMentionSuggestions();
  CP.busy = true;
  updateCopilotControls();
  try {
    await api('POST', '/copilot/chats/' + encodeURIComponent(chatId) + '/messages', {
      message,
      fileIds,
      timezoneOffset: new Date().getTimezoneOffset()
    });
    if (options.clearInput !== false && CP.active === chatId && input.value.trim() === message) input.value = '';
    if (options.clearFiles && CP.active === chatId) {
      CP.pendingFiles = [];
      renderCopilotPendingFiles();
    }
    const chat = CP.chats.find(c => c.id === chatId);
    if (chat) chat.running = true;
    updateCopilotControls();
    if (CP.active === chatId) await loadCopilotChat(chatId);
    return true;
  } catch (e) {
    if (CP.active === chatId) await loadCopilotChat(chatId, { quiet: true });
    toast(e.message || 'Pesan gagal dikirim', 'err');
    return false;
  } finally {
    CP.busy = false;
    updateCopilotControls();
  }
}
async function sendCopilotMessage(event) {
  event.preventDefault();
  const chat = CP.chats.find(item => item.id === CP.active);
  if (chat?.running) {
    await stopCopilotResponse();
    return;
  }
  await submitCopilotMessage($('#copilotInput').value.trim(), {
    fileIds: CP.pendingFiles.map(file => file.id),
    clearFiles: true
  });
}
async function stopCopilotResponse() {
  const chatId = CP.active;
  const chat = CP.chats.find(item => item.id === chatId);
  if (!chatId || !chat?.running || CP.stoppingChatId === chatId) return;
  CP.stoppingChatId = chatId;
  updateCopilotControls();
  try {
    const result = await api('POST', '/copilot/chats/' + encodeURIComponent(chatId) + '/stop', {});
    if (CP.active === chatId && !result.running) {
      const data = await api('GET', '/copilot/chats');
      CP.chats = data.chats || [];
      renderCopilotChats();
      await loadCopilotChat(chatId, { quiet: true });
    }
  } catch (error) {
    toast(error.message || 'Respons Copilot gagal dihentikan', 'err');
  } finally {
    if (CP.stoppingChatId === chatId) CP.stoppingChatId = null;
    updateCopilotControls();
  }
}
async function deleteCopilotChat() {
  if (!CP.active || !(await confirmD('Hapus chat?', 'Riwayat chat dan aktivitasnya akan dihapus.', 'Hapus', true))) return;
  try {
    await api('DELETE', '/copilot/chats/' + encodeURIComponent(CP.active));
    setActiveCopilotChat(null);
    await loadCopilot();
  } catch (e) {
    toast(e.message || 'Chat gagal dihapus', 'err');
  }
}
