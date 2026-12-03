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
