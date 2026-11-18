(function (root) {
'use strict';

const h = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const icon = name => h('span', 'ms', name);
const HEADER_PRESETS = [
  { value: 'bearer', label: 'Bearer token · Authorization' },
  { value: 'token', label: 'Token · Authorization' },
  { value: 'x-api-key', label: 'API key · X-API-Key' },
  { value: 'x-apikey', label: 'API key · X-ApiKey' },
  { value: 'apikey', label: 'API key · ApiKey' },
  { value: 'api-key', label: 'API key · Api-Key' },
  { value: 'x-api-token', label: 'API token · X-API-Token' },
  { value: 'x-auth-token', label: 'Auth token · X-Auth-Token' },
  { value: 'custom', label: 'Header kustom' }
];
let options = null;
let manager = null;
let managerList = null;

function closeMenu() {
  const menu = document.getElementById('copilotPlusMenu');
  if (menu) menu.classList.add('hidden');
}

function openManager() {
  if (!options) return;
  closeMenu();
  const overlay = h('div', 'ov copilot-mcp-overlay');
  const backdrop = h('div', 'back');
  const sheet = h('div', 'sheet');
  const card = h('div', 'sheet-card copilot-mcp-sheet');
  const heading = h('div', 'copilot-mcp-heading');
  const title = h('div');
  title.append(h('strong', null, 'MCP servers'), h('p', null, 'Konektor HTTP dengan kontrol izin per tool'));
  const close = h('button', 'term-action');
  close.type = 'button';
  close.title = 'Tutup';
  close.append(icon('close'));
  close.onclick = options.closeOv;
  heading.append(title, close);
  const content = h('div', 'copilot-mcp-content');
  const addForm = h('div', 'copilot-mcp-add-form');
  addForm.append(h('h3', null, 'Tambah MCP server'));

  const name = document.createElement('input');
  name.autocomplete = 'off';
  name.maxLength = 64;
  name.placeholder = 'contoh: docs';
  addForm.append(field('Nama konektor', name));

  const url = document.createElement('input');
  url.type = 'url';
  url.autocomplete = 'url';
  url.placeholder = 'https://server.example/mcp';
  addForm.append(field('URL endpoint /mcp', url));

  const headerSection = h('div', 'copilot-mcp-header-section');
  headerSection.append(h('div', 'copilot-mcp-header-label', 'Header autentikasi (opsional)'));
  const headerList = h('div', 'copilot-mcp-header-list');
  const addHeader = h('button', 'copilot-mcp-add-header', 'Tambah header');
  addHeader.type = 'button';
  headerSection.append(headerList, addHeader);
  addForm.append(headerSection);
  addForm.append(h('div', 'copilot-mcp-warning',
    'Server akan diuji saat ditambahkan. Pilih format header lalu isi token; header kustom juga tersedia. OAuth browser belum didukung. Token disimpan tanpa enkripsi dengan permission file terbatas dan tidak ditampilkan kembali. Izin otomatis hanya berlaku jika runtime menandai pemanggilan tool sebagai read-only.'));
  const save = h('button', 'copilot-mcp-save', 'Hubungkan dan simpan');
  save.type = 'button';
  addForm.append(save);
  managerList = h('div', 'copilot-mcp-list');
  content.append(addForm, managerList);
  card.append(heading, content);
  sheet.append(card);
  overlay.append(backdrop, sheet);
  backdrop.onclick = options.closeOv;
  const formManager = { name, url, headerList, headerRows: [], save };
  manager = formManager;
  addHeader.onclick = () => addHeaderRow(formManager);
  addHeaderRow(formManager);
  save.onclick = addServer;
  options.openOv(overlay);
  refreshServers().catch(error => {
    managerList.replaceChildren(h('div', 'copilot-mcp-empty', error.message || 'Daftar MCP gagal dimuat.'));
  });
  name.focus();
}

function field(label, input) {
  const wrapper = h('label', 'copilot-mcp-field');
  wrapper.append(h('span', null, label), input);
  return wrapper;
}

function addHeaderRow(form = manager) {
  if (!form) return;
  const row = h('div', 'copilot-mcp-header-row');
  const type = document.createElement('select');
  type.setAttribute('aria-label', 'Jenis autentikasi');
  HEADER_PRESETS.forEach(preset => {
    const option = document.createElement('option');
    option.value = preset.value;
    option.textContent = preset.label;
    type.append(option);
  });
  const values = h('div', 'copilot-mcp-header-values');
  const customName = document.createElement('input');
  customName.type = 'text';
  customName.autocomplete = 'off';
  customName.placeholder = 'Nama header, contoh: X-Workspace';
  customName.setAttribute('aria-label', 'Nama header kustom');
  customName.hidden = true;
  const token = document.createElement('input');
  token.type = 'password';
  token.autocomplete = 'new-password';
  token.maxLength = 4096;
  token.placeholder = 'Token atau nilai header';
  token.setAttribute('aria-label', 'Token atau nilai header');
  values.append(customName, token);
  const remove = h('button', 'copilot-mcp-header-remove');
  remove.type = 'button';
  remove.title = 'Hapus header';
  remove.setAttribute('aria-label', 'Hapus header');
  remove.append(icon('close'));
  const entry = { row, type, customName, token };
  const updateType = () => {
    customName.hidden = type.value !== 'custom';
    token.placeholder = type.value === 'custom' ? 'Nilai header' : 'Token autentikasi';
  };
  type.addEventListener('change', updateType);
  remove.onclick = () => {
    form.headerRows = form.headerRows.filter(item => item !== entry);
    row.remove();
  };
  row.append(type, values, remove);
  form.headerRows.push(entry);
  form.headerList.append(row);
  updateType();
}

async function refreshServers() {
  if (!managerList) return;
  const response = await options.api('GET', '/copilot/mcp/servers');
  const servers = response.servers || [];
  managerList.replaceChildren();
  if (!servers.length) {
    managerList.append(h('div', 'copilot-mcp-empty', 'Belum ada MCP server yang terpasang.'));
    return;
  }
  servers.forEach(server => managerList.append(serverCard(server)));
}

function serverCard(server) {
  const card = h('section', 'copilot-mcp-server');
  const head = h('div', 'copilot-mcp-server-head');
  const title = h('div', 'copilot-mcp-server-title');
  title.append(h('strong', null, server.name), h('small', null, server.url));
  const statusClass = ['failed', 'needs-auth'].includes(server.status) ? ' ' + server.status : '';
  const status = h('span', 'copilot-mcp-status' + statusClass,
    (server.status || 'unknown') + ' · ' + (server.tools || []).length + ' tools');
  const remove = h('button', 'copilot-mcp-remove');
  remove.type = 'button';
  remove.title = 'Hapus MCP server';
  remove.append(icon('delete'));
  remove.onclick = () => removeServer(server.name);
  head.append(title, status, remove);
  card.append(head);
  const headerNames = server.headerNames || [];
  card.append(h('div', 'copilot-mcp-headers',
    headerNames.length ? 'Header tersimpan: ' + headerNames.join(', ') : 'Tanpa header autentikasi'));
  (server.tools || []).forEach(tool => {
    const row = h('div', 'copilot-mcp-tool');
    const detail = h('div', 'copilot-mcp-tool-info');
    detail.append(h('strong', null, tool.name));
    if (tool.description) detail.append(h('small', null, tool.description));
    const button = h('button', 'copilot-mcp-policy' + (tool.requireApproval ? '' : ' auto'),
      tool.requireApproval ? 'Perlu izin' : 'Auto · read-only');
    button.type = 'button';
    button.title = tool.requireApproval
      ? 'Minta persetujuan setiap kali tool digunakan'
      : 'Lewati persetujuan hanya jika runtime menandai pemanggilan sebagai read-only';
    button.onclick = () => updateToolPolicy(server.name, tool, button);
    row.append(detail, button);
    card.append(row);
  });
  if (!(server.tools || []).length) {
    card.append(h('div', 'copilot-mcp-headers', 'Server belum mengekspos tools.'));
  }
  if (server.lastError) card.append(h('div', 'copilot-mcp-server-error', server.lastError));
  return card;
}

async function addServer() {
  if (!manager) return;
  const form = manager;
  const { name, url, save } = form;
  const headerValues = Object.create(null);
  const headerNames = new Set();
  for (const header of form.headerRows) {
    if (!header.token.value) continue;
    let headerName;
    let value = header.token.value;
    switch (header.type.value) {
      case 'bearer':
        headerName = 'Authorization';
        value = 'Bearer ' + value;
        break;
      case 'token':
        headerName = 'Authorization';
        value = 'Token ' + value;
        break;
      case 'x-api-key': headerName = 'X-API-Key'; break;
      case 'x-apikey': headerName = 'X-ApiKey'; break;
      case 'apikey': headerName = 'ApiKey'; break;
      case 'api-key': headerName = 'Api-Key'; break;
      case 'x-api-token': headerName = 'X-API-Token'; break;
      case 'x-auth-token': headerName = 'X-Auth-Token'; break;
      case 'custom':
        headerName = header.customName.value.trim();
        if (!headerName) {
          options.toast('Isi nama untuk header kustom', 'err');
          header.customName.focus();
          return;
        }
        break;
      default:
        options.toast('Jenis autentikasi tidak dikenal', 'err');
        return;
    }
    const normalizedName = headerName.toLowerCase();
    if (headerNames.has(normalizedName)) {
      options.toast('Header ' + headerName + ' dipilih lebih dari sekali', 'err');
      return;
    }
    headerNames.add(normalizedName);
    Object.defineProperty(headerValues, headerName, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  save.disabled = true;
  save.textContent = 'Menyambungkan…';
  try {
    await options.api('POST', '/copilot/mcp/servers', {
      name: name.value,
      url: url.value,
      headers: headerValues
    });
    name.value = '';
    url.value = '';
    form.headerList.replaceChildren();
    form.headerRows = [];
    addHeaderRow(form);
    await refreshServers();
    options.toast('MCP server tersambung dan disimpan');
  } catch (error) {
    options.toast(error.message || 'MCP server gagal ditambahkan', 'err');
  } finally {
    save.disabled = false;
    save.textContent = 'Hubungkan dan simpan';
  }
}

async function updateToolPolicy(serverName, tool, button) {
  button.disabled = true;
  try {
    const requireApproval = !tool.requireApproval;
    await options.api('PUT', '/copilot/mcp/servers/' + encodeURIComponent(serverName) + '/tool-policy', {
      toolName: tool.name,
      requireApproval
    });
    await refreshServers();
  } catch (error) {
    options.toast(error.message || 'Kebijakan tool gagal diubah', 'err');
  } finally {
    button.disabled = false;
  }
}

async function removeServer(name) {
  const confirmed = await options.confirmD(
    'Hapus MCP server?',
    name + ' dan pengaturan izin tools-nya akan dihapus dari panel.',
    'Hapus',
    true
  );
  if (!confirmed) return;
  try {
    await options.api('DELETE', '/copilot/mcp/servers/' + encodeURIComponent(name));
    await refreshServers();
    options.toast('MCP server dihapus');
  } catch (error) {
    options.toast(error.message || 'MCP server gagal dihapus', 'err');
  }
}

function init(config) {
  options = config;
  const button = document.getElementById('copilotPlus');
  const menu = document.getElementById('copilotPlusMenu');
  const manage = document.getElementById('copilotMcpManage');
  if (!button || !menu || !manage) return;
  button.addEventListener('click', event => {
    event.preventDefault();
    menu.classList.toggle('hidden');
  });
  manage.addEventListener('click', openManager);
  document.addEventListener('pointerdown', event => {
    const wrapper = button.parentElement;
    if (wrapper && !wrapper.contains(event.target)) closeMenu();
  });
}

root.CopilotMcp = { init };
})(window);
