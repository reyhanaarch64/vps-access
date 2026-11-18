(function () {
'use strict';

const $ = (s, r) => (r || document).querySelector(s);
const escHtml = s => String(s).replace(/&/g,"&").replace(/</g,"<").replace(/>/g,">");
function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const ic = name => h('span', 'ms', name);
function ib(name, cls) {
  const b = h('button', cls || 'nbtn');
  b.type = 'button';
  b.append(ic(name));
  return b;
}
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* abaikan */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* abaikan */ } }
};

const S = {
  token: LS.get('vpsacc_token', ''), path: '', parent: null, scope: '/root', items: [],
  sel: new Set(), selecting: false, clip: null, view: 'files', sort: LS.get('vpsacc_sort', 'name'),
  hidden: LS.get('vpsacc_hidden', '0') === '1', shown: 300, flash: null, sys: null
};

const join = (a, b) => (a === '/' ? '' : a) + '/' + b;
const baseOf = p => (p === '/' ? '/' : p.slice(p.lastIndexOf('/') + 1));
const dirOf = p => { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };
const enc = encodeURIComponent;
const hashEnc = p => '#' + encodeURI(p).replace(/#/g, '%23').replace(/\?/g, '%3F');
const hashDec = () => { try { return decodeURIComponent(location.hash.slice(1)); } catch (e) { return ''; } };
const full = name => join(S.path, name);
const inScope = p => S.scope === '/' || p === S.scope || p.startsWith(S.scope + '/');
const getItem = n => S.items.find(i => i.name === n);

function fmtSize(n) {
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < 3);
  return (n >= 100 ? n.toFixed(0) : n.toFixed(1)).replace('.', ',') + ' ' + u[i];
}
function fmtDate(ms) {
  try {
    if (window.dayjs) {
      const d = window.dayjs(ms);
      const diff = Date.now() - ms;
      if (typeof d.fromNow === 'function' && diff < 6 * 864e5 && diff > -6e4) return d.fromNow();
      return d.format('D MMM YYYY, HH:mm');
    }
  } catch (e) { /* pakai bawaan */ }
  return new Date(ms).toLocaleString('id-ID');
}
function rwx(m) {
  return String(m).slice(-3).padStart(3, '0').split('').map(c => {
    const d = +c;
    return (d & 4 ? 'r' : '-') + (d & 2 ? 'w' : '-') + (d & 1 ? 'x' : '-');
  }).join('');
}

const IMG = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;
const VID = /\.(mp4|webm|mov|m4v)$/i;
const AUD = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;
const ZIP = /\.zip$/i;
const BIN = /\.(tar|gz|tgz|bz2|xz|7z|rar|pdf|apk|exe|so|bin|iso|jar|class|woff2?|ttf|otf)$/i;
const KINDS = [
  [/\.(js|mjs|cjs)$/i, 'javascript', '#e3a900'], [/\.(ts|tsx|jsx)$/i, 'javascript', '#3178c6'],
  [/\.php$/i, 'php', '#7a86b8'], [/\.html?$/i, 'html', '#e8590c'], [/\.s?css$/i, 'css', '#2f6fed'],
  [/\.json$/i, 'data_object', '#f08c00'], [/\.(py|go|java|kt|c|h|cpp|rs|rb|pl|lua|cs)$/i, 'code', '#5e5ce6'],
  [/\.(sh|bash|zsh)$|^\.?(bashrc|profile|zshrc|bash_\w+)$/i, 'terminal', '#30b94d'], [/\.(md|markdown)$/i, 'article', '#6e6ee8'],
  [/\.(ya?ml|toml|ini|conf|env|service|properties)$/i, 'settings', '#8e8e93'], [/\.log$/i, 'receipt_long', '#8e8e93'],
  [/\.sql$/i, 'database', '#ff6b35'], [/\.pdf$/i, 'picture_as_pdf', '#ff3b30'],
  [/\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i, 'folder_zip', '#b08d57'],
  [IMG, 'image', '#ff375f'], [VID, 'movie', '#bf5af2'], [AUD, 'music_note', '#ff6a00'],
  [/\.(txt|csv|tsv|xml)$/i, 'description', '#8e8e93']
];
function kindOf(it) {
  if (it.type === 'dir') return { icon: 'folder', color: '#2aa7f5', k: 'dir' };
  const k = IMG.test(it.name) ? 'img' : VID.test(it.name) ? 'video' : AUD.test(it.name) ? 'audio' : ZIP.test(it.name) ? 'zip' : BIN.test(it.name) ? 'bin' : 'text';
  for (const [re, icon, color] of KINDS) if (re.test(it.name)) return { icon, color, k };
  return { icon: 'draft', color: '#8e8e93', k };
}

let lastErrToastAt = 0;
let lastErrToastMsg = '';
function toast(msg, kind) {
  if (kind === 'err') {
    const now = Date.now();
    const isNet = /server|terhubung|koneksi|network|fetch/i.test(String(msg || ''));
    if (isNet && now - lastErrToastAt < 2500) return;
    if (msg === lastErrToastMsg && now - lastErrToastAt < 1800) return;
    lastErrToastAt = now;
    lastErrToastMsg = String(msg || '');
  }
  const t = h('div', 'toast' + (kind === 'err' ? ' err' : ''));
  t.append(ic(kind === 'err' ? 'error' : 'check_circle'), h('span', null, msg));
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, kind === 'err' ? 4500 : 2200);
}
let busyN = 0;
function busy(d) {
  busyN += d;
  $('#bar').classList.toggle('hidden', busyN <= 0);
}
async function run(fn) {
  busy(1);
  try {
    return await fn();
  } catch (e) {
    if (!e || e.name !== 'AbortError') toast((e && e.message) || 'Gagal', 'err');
    return undefined;
  } finally {
    busy(-1);
  }
}

async function api(method, url, body, o) {
  o = o || {};
  const opt = { method, headers: { Authorization: 'Bearer ' + S.token }, signal: o.signal };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  let r;
  try {
    r = await fetch('/api' + url, opt);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Tidak bisa terhubung ke server');
  }
  let data = null;
  try { data = await r.json(); } catch (e) { /* bukan json */ }
  if (r.status === 401 && !o.quiet) {
    doLogout('Sesi habis, masuk lagi');
    const er = new Error('Token tidak valid');
    er.name = 'AbortError';
    throw er;
  }
  if (!r.ok) {
    const er = new Error((data && data.error) || 'Error ' + r.status);
    er.status = r.status;
    throw er;
  }
  return data;
}

// tumpukan overlay, biar tombol back hp nutup sheet/editor
const ovs = [];
let skipPop = false;
const histDepth = () => (history.state && history.state.ov) || 0;
function openOv(node, o) {
  o = o || {};
  const e = { node, dirty: o.dirty, ask: o.ask, onhide: o.onhide };
  const orphan = histDepth() > ovs.length;
  ovs.push(e);
  if (orphan) history.replaceState({ ov: ovs.length }, '');
  else history.pushState({ ov: ovs.length }, '');
  document.body.appendChild(node);
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add('in')));
  return e;
}
function hideEntry(e) {
  e.node.classList.remove('in');
  if (e.onhide) e.onhide();
  setTimeout(() => e.node.remove(), 300);
}
function closeOv() {
  const e = ovs[ovs.length - 1];
  if (!e) return;
  if (histDepth() === ovs.length) history.back();
  else { ovs.pop(); hideEntry(e); }
}
function cleanOrphan() {
  const extra = histDepth() - ovs.length;
  if (extra > 0) { skipPop = true; history.go(-extra); }
}
function closeSilent() {
  const e = ovs.pop();
  if (e) hideEntry(e);
  setTimeout(cleanOrphan, 0);
}
function closeAllOv() {
  while (ovs.length) hideEntry(ovs.pop());
  setTimeout(cleanOrphan, 0);
}
window.addEventListener('popstate', ev => {
  if (skipPop) { skipPop = false; return; }
  const d = (ev.state && ev.state.ov) || 0;
  if (ovs.length > d) {
    const e = ovs[ovs.length - 1];
    if (e.dirty && e.dirty()) {
      history.pushState({ ov: ovs.length }, '');
      e.ask();
      return;
    }
    ovs.pop();
    hideEntry(e);
  } else {
    route();
  }
});

const OK = {};
function dialog(o) {
  return new Promise(resolve => {
    let result = o.cancelVal === undefined ? null : o.cancelVal;
    const ov = h('div', 'ov dlg');
    const back = h('div', 'back');
    const box = h('div', 'dialog');
    const body = h('div', 'dlg-body');
    if (o.title) body.append(h('div', 'dlg-title', o.title));
    if (o.msg) body.append(h('div', 'dlg-msg', o.msg));
    let inp = null;
    if (o.input) {
      inp = h('input', 'dlg-input');
      inp.value = o.value || '';
      inp.placeholder = o.placeholder || '';
      inp.autocapitalize = 'off';
      inp.autocomplete = 'off';
      inp.spellcheck = false;
      body.append(inp);
    }
    if (o.extra) body.append(o.extra);
    const btns = h('div', 'dlg-btns' + (o.col ? ' col' : ''));
    const finish = v => { result = v; closeOv(); };
    (o.buttons || []).forEach(b => {
      const bt = h('button', 'dlg-btn' + (b.cls ? ' ' + b.cls : ''), b.label);
      bt.type = 'button';
      bt.onclick = () => finish(b.val === OK ? (inp ? inp.value : true) : b.val);
      btns.append(bt);
    });
    if (inp) inp.addEventListener('keydown', e => { if (e.key === 'Enter') finish(inp.value); });
    box.append(body, btns);
    ov.append(back, box);
    back.onclick = () => closeOv();
    openOv(ov, { onhide: () => resolve(result) });
    if (inp) {
      setTimeout(() => {
        inp.focus();
        if (o.selectBase) {
          const i = inp.value.lastIndexOf('.');
          inp.setSelectionRange(0, i > 0 ? i : inp.value.length);
        } else inp.select();
      }, 320);
    }
  });
}
const confirmD = (title, msg, okLabel, danger) => dialog({
  title, msg, cancelVal: false,
  buttons: [{ label: 'Batal', val: false }, { label: okLabel || 'Ya', val: OK, cls: 'b' + (danger ? ' red' : '') }]
});
const promptD = (title, msg, value, okLabel, selectBase) => dialog({
  title, msg, input: true, value, selectBase, cancelVal: null,
  buttons: [{ label: 'Batal', val: null }, { label: okLabel || 'Simpan', val: OK, cls: 'b' }]
});

function sheet(title, items, o) {
  o = o || {};
  const ov = h('div', 'ov');
  const back = h('div', 'back');
  const wrap = h('div', 'sheet');
  const card = h('div', 'sheet-card');
  if (title) card.append(h('div', 'sh-title', title));
  items.forEach(it => {
    if (it.node) { card.append(it.node); return; }
    if (it.kv) {
      const r = h('div', 'kv');
      r.append(h('span', null, it.kv[0]), h('span', null, it.kv[1]));
      card.append(r);
      return;
    }
    const b = h('button', 'sh-item' + (it.red ? ' red' : '') + (it.dim ? ' dim' : '') + (it.fn ? '' : ' disabled'));
    b.type = 'button';
    if (it.icon) b.append(ic(it.icon));
    const lblWrap = h('span', 'lbl');
    lblWrap.append(document.createTextNode(it.label));
    if (it.sub) {
      const sm = h('small', 'sh-sub', it.sub);
      lblWrap.append(sm);
    }
    b.append(lblWrap);
    if (it.tick) b.append(h('span', 'ms tick', 'check'));
    if (it.fn) b.onclick = () => { closeSilent(); it.fn(); };
    else b.disabled = true;
    card.append(b);
  });
  const cancel = h('button', 'sh-cancel', o.cancel || 'Tutup');
  cancel.type = 'button';
  cancel.onclick = () => closeOv();
  wrap.append(card, cancel);
  ov.append(back, wrap);
  back.onclick = () => closeOv();
  openOv(ov);
}

function visibleItems() {
  const a = S.items.filter(i => S.hidden || i.name[0] !== '.');
  const cmp = {
    name: (x, y) => x.name.localeCompare(y.name, 'id', { numeric: true, sensitivity: 'base' }),
    date: (x, y) => y.mtime - x.mtime,
    size: (x, y) => y.size - x.size
  }[S.sort];
  a.sort((x, y) => (x.type === 'dir' ? 0 : 1) - (y.type === 'dir' ? 0 : 1) || cmp(x, y));
  return a;
}

function rowEl(it) {
  const k = kindOf(it);
  const r = h('div', 'row' + (S.sel.has(it.name) ? ' sel' : ''));
  r.dataset.name = it.name;
  const chk = h('span', 'chk');
  chk.append(ic('check'));
  const box = h('div', 'ico');
  box.style.background = k.color;
  box.append(ic(k.icon));
  const main = h('div', 'rmain');
  main.append(h('div', 'rname', it.name));
  let meta = (it.type === 'dir' ? 'Folder' : fmtSize(it.size)) + ' • ' + fmtDate(it.mtime) + ' • ' + it.mode;
  if (it.link) meta = (it.broken ? 'Link rusak' : 'Link') + ' • ' + meta;
  main.append(h('div', 'rmeta', meta));
  const more = ib('more_horiz', 'rmore');
  r.append(chk, box, main, more);
  return r;
}

function render() {
  const items = visibleItems();
  const nm = baseOf(S.path);
  $('#largeTitle').textContent = nm;
  const cr = $('#crumbs');
  cr.textContent = '';
  const mk = (label, p, cur) => {
    const b = h('button', 'crumb' + (cur ? ' cur' : ''), label);
    b.type = 'button';
    if (!inScope(p)) b.disabled = true;
    b.onclick = () => { if (p !== S.path) go(p); };
    cr.append(b);
  };
  mk('/', '/', S.path === '/');
  const segs = S.path.split('/').filter(Boolean);
  let acc = '';
  segs.forEach((s, i) => { acc += '/' + s; mk(s, acc, i === segs.length - 1); });
  requestAnimationFrame(() => { cr.scrollLeft = cr.scrollWidth; });

  const list = $('#list');
  list.textContent = '';
  list.classList.toggle('selecting', S.selecting);
  if (!items.length) {
    const e = h('div', 'empty');
    e.append(ic('folder_open'), h('div', null, 'Folder kosong'));
    list.append(e);
  } else {
    const g = h('div', 'group');
    items.slice(0, S.shown).forEach(it => g.append(rowEl(it)));
    if (items.length > S.shown) {
      const m = h('button', 'morerow', 'Tampilkan lebih banyak (' + (items.length - S.shown) + ')');
      m.type = 'button';
      m.dataset.more = '1';
      g.append(m);
    }
    list.append(g);
  }
  const nd = items.filter(i => i.type === 'dir').length;
  const hid = S.items.length - items.length;
  $('#foot').textContent = items.length ? nd + ' folder, ' + (items.length - nd) + ' berkas' + (hid ? ' • ' + hid + ' tersembunyi' : '') : (hid ? hid + ' item tersembunyi' : '');
  chrome();
  if (S.flash) {
    const row = [...list.querySelectorAll('.row')].find(r => r.dataset.name === S.flash);
    if (row) { row.classList.add('flash'); row.scrollIntoView({ block: 'center' }); }
    S.flash = null;
  }
}

function chrome() {
  const files = S.view === 'files';
  $('#scroll').classList.toggle('hidden', !files);
  $('#terminalView').classList.toggle('hidden', S.view !== 'terminal');
  $('#processView').classList.toggle('hidden', S.view !== 'processes');
  $('#packageView').classList.toggle('hidden', S.view !== 'packages');
  $('#copilotView').classList.toggle('hidden', S.view !== 'copilot');
  $('#nav').classList.toggle('selecting', files && S.selecting);
  $('#nav').classList.toggle('scrolled', !files || $('#scroll').scrollTop > 48);
  const up = $('#btnUp');
  up.textContent = '';
  const sel = $('#btnSel');
  up.classList.toggle('hidden', !files);
  sel.classList.toggle('hidden', !files);
  // search cuma di layar file, menu ada di semua layar kecuali lagi mode pilih
  $('#btnSearch').classList.toggle('hidden', !files || S.selecting);
  $('#btnMenu').classList.toggle('hidden', files && S.selecting);
  if (files && S.selecting) {
    up.className = 'nbtn txt';
    up.textContent = 'Semua';
    sel.textContent = 'Selesai';
    $('#navTitle').textContent = S.sel.size ? S.sel.size + ' dipilih' : 'Pilih item';
  } else {
    up.className = 'nbtn' + (files && S.parent ? '' : ' dis');
    up.append(ic('arrow_back_ios_new'));
    sel.textContent = 'Pilih';
    $('#navTitle').textContent = files ? baseOf(S.path) : ({ terminal: 'Terminal', processes: 'Proses', packages: 'Package', copilot: 'Copilot' }[S.view] || '');
  }
  $('#tabbar').classList.toggle('hidden', S.selecting && files);
  const sb = $('#selbar');
  sb.classList.toggle('hidden', !S.selecting || !files);
  sb.classList.toggle('none', S.sel.size === 0);
  document.querySelectorAll('#tabbar .tab').forEach(t => t.classList.toggle('active',
    (S.view === 'files' && t.id === 'tabHome') || (S.view === 'terminal' && t.id === 'tabTerminal') || (S.view === 'processes' && t.id === 'tabProcesses') || (S.view === 'packages' && t.id === 'tabPackages') || (S.view === 'copilot' && t.id === 'tabCopilot')));
  up.classList.toggle('hidden', !files);
  sel.classList.toggle('hidden', !files);
  const pb = $('#pasteBar');
  if (files && S.clip && !S.selecting) {
    pb.classList.remove('hidden');
    $('#pasteTxt').textContent = S.clip.from.length + ' item ' + (S.clip.mode === 'move' ? 'dipotong' : 'disalin');
  } else pb.classList.add('hidden');
}

function updateSel() {
  $('#list').querySelectorAll('.row').forEach(r => r.classList.toggle('sel', S.sel.has(r.dataset.name)));
  chrome();
}
function exitSelect() {
  S.selecting = false;
  S.sel.clear();
  render();
}

function go(p) {
  history.pushState({ nav: 1 }, '', hashEnc(p));
  load(p);
}
function route() {
  load(hashDec() || S.scope);
}
function startAt(p) {
  history.replaceState({ nav: 1 }, '', hashEnc(p));
  load(p);
}
async function load(p, keepScroll) {
  if (S.view !== 'files') setView('files');
  const top = $('#scroll').scrollTop;
  const d = await run(() => api('GET', '/list?path=' + enc(p)));
  if (!d) {
    if (!S.path && p !== S.scope) return load(S.scope);
    return;
  }
  S.path = d.path;
  S.parent = d.parent;
  S.scope = d.scope;
  S.items = d.items;
  S.sel.clear();
  S.selecting = false;
  S.shown = 300;
  if (hashDec() !== d.path) history.replaceState(history.state, '', hashEnc(d.path));
  render();
  $('#scroll').scrollTop = keepScroll ? top : 0;
}
const reload = () => load(S.path, true);

function report(r, verb) {
  if (r.failed && r.failed.length) toast(r.ok.length + ' ' + verb + ', ' + r.failed.length + ' gagal: ' + r.failed[0].error, 'err');
  else toast(r.ok.length + ' item ' + verb);
}

function openItem(it) {
  const k = kindOf(it);
  if (it.type === 'dir') go(full(it.name));
  else if (k.k === 'img' || k.k === 'video' || k.k === 'audio') openPreview(it);
  else if (isShell(it)) itemMenu(it);
  else if (k.k === 'text') openEditor(it.name).then(ok => { if (ok === false) itemMenu(it); });
  else itemMenu(it);
}

function itemMenu(it) {
  const k = kindOf(it);
  const items = [];
  if (isShell(it)) items.push({ label: 'Jalankan', icon: 'play_arrow', fn: () => opRunScript(it.name) });
  if (it.type === 'dir') items.push({ label: 'Buka', icon: 'folder_open', fn: () => go(full(it.name)) });
  else if (k.k === 'text') items.push({ label: 'Edit', icon: 'edit', fn: () => openEditor(it.name) });
  else if (k.k === 'img' || k.k === 'video' || k.k === 'audio') items.push({ label: 'Lihat', icon: 'visibility', fn: () => openPreview(it) });
  items.push(
    { label: 'Ubah nama', icon: 'drive_file_rename_outline', fn: () => opRename(it.name) },
    { label: 'Salin', icon: 'content_copy', fn: () => opClip('copy', [it.name]) },
    { label: 'Pindahkan', icon: 'drive_file_move', fn: () => opClip('move', [it.name]) }
  );
  if (it.type !== 'dir') items.push({ label: 'Unduh', icon: 'download', fn: () => opDownload(it.name) });
  // satu tombol aja, berubah sesuai status publikasi (file dan folder)
  if (it.pub === 'active') {
    items.push({ label: 'Link publik', icon: 'link', fn: () => opPublicLink(it.name) });
    if (it.type === 'dir') items.push({ label: 'Pengaturan folder publik', icon: 'tune', fn: () => opFolderSettings(it.name) });
  } else if (it.pub === 'inactive') items.push({ label: 'Aktifkan publikasi', icon: 'public', fn: () => opPublish(it.name, true) });
  else items.push({ label: 'Publikasikan', icon: 'public', fn: () => opPublish(it.name) });
  items.push({ label: 'Zip', icon: 'folder_zip', fn: () => opZip([it.name]) });
  if (k.k === 'zip') items.push({ label: 'Ekstrak di sini', icon: 'unarchive', fn: () => opUnzip([it.name]) });
  items.push(
    { label: 'Izin akses', icon: 'lock', fn: () => opChmod([it.name]) },
    { label: 'Info', icon: 'info', fn: () => opInfo(it.name) },
    { label: 'Hapus', icon: 'delete', red: true, fn: () => opDelete([it.name]) }
  );
  sheet(it.name, items);
}

// salin teks ke clipboard
function copyText(t) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(() => toast('Link disalin')).catch(() => toast(t));
  } else toast(t);
}

// update status publikasi file di daftar yang lagi tampil
function setPubState(name, st) {
  const cur = S.items.find(x => x.name === name);
  if (cur) cur.pub = st;
}

async function showPublicLink(title, url) {
  const v = await dialog({
    title: title,
    msg: url,
    col: true,
    cancelVal: null,
    buttons: [
      { label: 'Salin link', val: 'copy', cls: 'b' },
      { label: 'Tutup', val: 'ok' }
    ]
  });
  if (v === 'copy') copyText(url);
}

async function opPublish(name, again) {
  const cur = getItem(name);
  const isDir = !!(cur && cur.type === 'dir');
  const body = { path: full(name) };
  // folder baru: tanya opsi dulu, kalau cuma diaktifkan lagi pakai pengaturan lama
  if (isDir && !again) {
    const o = await folderOptDialog('Publikasikan folder', { recursive: false, exclude: [] }, 'Publikasikan');
    if (!o) return;
    body.recursive = o.recursive;
    body.exclude = o.exclude;
  }
  const r = await run(() => api('POST', '/public/publish', body));
  if (!r) return;
  setPubState(name, 'active');
  await showPublicLink(again ? 'Publikasi diaktifkan' : (isDir ? 'Folder dipublikasikan' : 'File dipublikasikan'), r.url);
}

// dialog opsi publikasi folder: ikut sub folder atau nggak + daftar pengecualian
async function folderOptDialog(title, cur, okLabel) {
  const state = { recursive: !!cur.recursive };
  const box = h('div');
  const row = h('div', 'dlg-opt');
  const lbl = h('div');
  lbl.append(document.createTextNode('Sertakan sub folder'));
  lbl.append(h('small', null, 'Mati: cuma isi folder ini yang bisa dibuka'));
  const sw = h('button', 'sw' + (state.recursive ? ' on' : ''));
  sw.type = 'button';
  sw.onclick = () => { state.recursive = !state.recursive; sw.classList.toggle('on', state.recursive); };
  row.append(lbl, sw);
  const cap = h('div', 'dlg-lbl', 'Dikecualikan (satu per baris)');
  const area = h('textarea', 'dlg-area');
  area.value = (cur.exclude || []).join('\n');
  area.placeholder = '.git\n*.log\nnode_modules\nsub/cache';
  area.autocapitalize = 'off';
  area.autocomplete = 'off';
  area.spellcheck = false;
  box.append(row, cap, area);
  const ok = await dialog({
    title, msg: 'Isi folder tampil live sesuai folder aslinya.', extra: box, cancelVal: null,
    buttons: [{ label: 'Batal', val: null }, { label: okLabel || 'Simpan', val: OK, cls: 'b' }]
  });
  if (!ok) return null;
  return { recursive: state.recursive, exclude: area.value };
}

// simpan pengaturan folder yang sudah dipublikasikan
async function folderSettings(it) {
  const o = await folderOptDialog('Pengaturan folder publik', it, 'Simpan');
  if (!o) return false;
  const r = await run(() => api('POST', '/public/settings', { path: it.path, recursive: o.recursive, exclude: o.exclude }));
  if (r) toast('Pengaturan disimpan');
  return !!r;
}

async function opFolderSettings(name) {
  const d = await run(() => api('GET', '/public'));
  if (!d) return;
  const p = full(name);
  const it = (d.items || []).find(x => x.path === p);
  if (!it) {
    setPubState(name, null);
    toast('Data publikasi tidak ditemukan', 'err');
    return;
  }
  await folderSettings(it);
}

async function opPublicLink(name) {
  const d = await run(() => api('GET', '/public'));
  if (!d) return;
  const p = full(name);
  const it = (d.items || []).find(x => x.path === p);
  if (!it) {
    setPubState(name, null);
    toast('Data publikasi tidak ditemukan', 'err');
    return;
  }
  await showPublicLink('Link publik', it.url);
}

// judul pemisah bagian di dalam sheet
const pubSection = text => ({ node: h('div', 'sh-sec', text) });

async function openPublicFiles() {
  const d = await run(() => api('GET', '/public'));
  if (!d) return;
  const items = d.items || [];
  if (!items.length) {
    sheet('File publik', [{ label: 'Belum ada file atau folder yang pernah dipublikasikan', icon: 'info', fn: null }]);
    return;
  }
  const active = items.filter(x => x.active);
  const off = items.filter(x => !x.active);
  const rows = [];
  const addItem = it => {
    const isDir = it.type === 'dir';
    const info = isDir
      ? (it.exists ? 'Folder · ' + (it.recursive ? 'dengan sub folder' : 'isi folder saja') : 'folder hilang')
      : (it.exists ? fmtSize(it.size || 0) : 'file hilang');
    rows.push({
      label: it.name,
      icon: isDir ? (it.active ? 'folder_shared' : 'folder_off') : (it.active ? 'public' : 'public_off'),
      dim: !it.active,
      sub: info + ' · dibuka ' + (it.hits || 0) + 'x',
      fn: () => publicFileSheet(it)
    });
  };
  rows.push(pubSection('Aktif (' + active.length + ')'));
  if (active.length) active.forEach(addItem);
  else rows.push({ label: 'Tidak ada yang aktif', icon: 'info', dim: true, fn: null });
  rows.push(pubSection('Nonaktif (' + off.length + ')'));
  if (off.length) off.forEach(addItem);
  else rows.push({ label: 'Tidak ada yang nonaktif', icon: 'info', dim: true, fn: null });
  sheet('File publik', rows);
}

function publicFileSheet(it) {
  const isDir = it.type === 'dir';
  const items = [
    { kv: ['Status', it.active ? 'Aktif' : 'Nonaktif'] },
    { kv: ['Path', it.path] }
  ];
  if (isDir) {
    items.push({ kv: ['Jenis', 'Folder'] });
    items.push({ kv: ['Sub folder', it.recursive ? 'Ikut' : 'Tidak'] });
    items.push({ kv: ['Dikecualikan', (it.exclude && it.exclude.length) ? it.exclude.join(', ') : '-'] });
  }
  if (it.active) {
    items.push({ label: 'Salin link', icon: 'link', fn: () => copyText(it.url) });
    items.push({ label: 'Cabut publikasi', icon: 'public_off', fn: async () => {
      const r = await run(() => api('POST', '/public/unpublish', { path: it.path }));
      if (r) { toast('Publikasi dicabut (URL tetap)'); openPublicFiles(); }
    }});
  } else if (it.exists) {
    items.push({ label: 'Aktifkan publikasi', icon: 'public', fn: async () => {
      const r = await run(() => api('POST', '/public/publish', { path: it.path }));
      if (r) {
        toast('Publikasi diaktifkan (URL sama)');
        if (r.url && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(r.url).catch(() => {});
        }
        openPublicFiles();
      }
    }});
  }
  if (isDir && it.exists) {
    items.push({ label: 'Ubah pengaturan', icon: 'tune', fn: async () => {
      if (await folderSettings(it)) openPublicFiles();
    }});
  }
  items.push(pubSection('Database'));
  items.push({ label: 'Hapus dari database', icon: 'delete_forever', red: true, fn: async () => {
    const ok = await confirmD(
      'Hapus dari database?',
      'Link lama mati permanen. Kalau dipublikasikan lagi nanti, URL-nya baru (random).',
      'Hapus', true
    );
    if (!ok) return;
    const r = await run(() => api('POST', '/public/remove', { path: it.path }));
    if (r) {
      setPubState(it.name, null);
      toast('Dihapus dari database');
      openPublicFiles();
    }
  }});
  sheet(it.name, items);
}
async function opDelete(names) {
  const ok = await confirmD(names.length === 1 ? 'Hapus "' + names[0] + '"?' : 'Hapus ' + names.length + ' item?', 'Tidak bisa dibatalkan.', 'Hapus', true);
  if (!ok) return;
  const r = await run(() => api('POST', '/delete', { paths: names.map(full) }));
  if (!r) return;
  report(r, 'dihapus');
  await reload();
}
async function opRename(name) {
  const n = await promptD('Ubah nama', null, name, 'Simpan', true);
  if (!n || n === name) return;
  if (n.includes('/')) { toast('Nama tidak boleh mengandung /', 'err'); return; }
  const r = await run(() => api('POST', '/rename', { path: full(name), newName: n }));
  if (!r) return;
  report(r, 'diubah namanya');
  await reload();
}
function opClip(mode, names) {
  S.clip = { mode, from: names.map(full) };
  S.selecting = false;
  S.sel.clear();
  render();
  toast(names.length + ' item ' + (mode === 'move' ? 'dipotong, buka folder tujuan lalu Tempel' : 'disalin, buka folder tujuan lalu Tempel'));
}
async function opPaste() {
  const c = S.clip;
  if (!c) return;
  const r = await run(() => api('POST', c.mode === 'move' ? '/move' : '/copy', { from: c.from, to: S.path }));
  if (!r) return;
  report(r, c.mode === 'move' ? 'dipindah' : 'disalin');
  if (c.mode === 'move') {
    const left = c.from.filter(p => r.failed.some(f => f.path === p));
    S.clip = left.length ? { mode: 'move', from: left } : null;
  }
  await reload();
}
async function opNewFolder() {
  const n = await promptD('Folder baru', null, 'Folder baru', 'Buat');
  if (!n) return;
  if (n.includes('/')) { toast('Nama tidak boleh mengandung /', 'err'); return; }
  const r = await run(() => api('POST', '/mkdir', { path: full(n) }));
  if (!r) return;
  report(r, 'dibuat');
  await reload();
}
async function opNewFile() {
  const n = await promptD('File baru', 'Contoh: skrip.sh', '', 'Buat');
  if (!n) return;
  if (n.includes('/')) { toast('Nama tidak boleh mengandung /', 'err'); return; }
  if (getItem(n)) { toast('Nama itu sudah dipakai', 'err'); return; }
  const r = await run(() => api('PUT', '/write', { path: full(n), content: '' }));
  if (!r) return;
  await reload();
  openEditor(n);
}
async function opZip(names) {
  const n = await promptD('Buat zip', names.length + ' item', names.length === 1 ? names[0] + '.zip' : 'arsip.zip', 'Buat');
  if (!n) return;
  if (n.includes('/')) { toast('Nama tidak boleh mengandung /', 'err'); return; }
  const r = await run(() => api('POST', '/zip', { paths: names.map(full), out: join(S.path, n) }));
  if (!r) return;
  exitSelect();
  toast('Arsip dibuat: ' + baseOf(r.path));
  await reload();
}
async function opUnzip(names) {
  const choice = await dialog({
    title: 'Ekstrak arsip',
    msg: names.length + ' file zip',
    cancelVal: null,
    col: true,
    buttons: [
      { label: 'Ekstrak di sini', val: 'here', cls: 'b' },
      { label: 'Ekstrak ke folder…', val: 'to' },
      { label: 'Batal', val: null }
    ]
  });
  if (!choice) return;
  let body = { paths: names.map(full) };
  if (choice === 'to') {
    const dest = await promptD('Ekstrak ke', 'Path folder tujuan (absolut atau relatif ke scope)', S.path, 'Ekstrak');
    if (!dest) return;
    body.to = dest.startsWith('/') ? dest : join(S.path, dest);
    body.subfolder = true;
  }
  const r = await run(() => api('POST', '/unzip', body));
  if (!r) return;
  report(r, 'diekstrak');
  await reload();
}
async function opDownload(name) {
  const t = await run(() => api('POST', '/ticket', { path: full(name) }));
  if (!t) return;
  const a = document.createElement('a');
  a.href = t.url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
async function opInfo(name) {
  const d = await run(() => api('GET', '/info?path=' + enc(full(name))));
  if (!d) return;
  const rows = [{ kv: ['Nama', d.name] }, { kv: ['Lokasi', dirOf(d.path)] }, { kv: ['Jenis', (d.type === 'dir' ? 'Folder' : 'File') + (d.link ? ' (symlink)' : '')] }];
  if (d.type !== 'dir') rows.push({ kv: ['Ukuran', fmtSize(d.size) + ' (' + d.size.toLocaleString('id-ID') + ' byte)'] });
  rows.push({ kv: ['Izin', d.mode + '  ' + rwx(d.mode)] }, { kv: ['Pemilik (uid:gid)', d.uid + ':' + d.gid] }, { kv: ['Diubah', fmtDate(d.mtime)] });
  if (d.birth) rows.push({ kv: ['Dibuat', fmtDate(d.birth)] });
  if (d.target) rows.push({ kv: ['Tujuan link', d.target] });
  sheet('Info', rows);
}
function opChmod(names) {
  const first = getItem(names[0]);
  let m = parseInt(String(first.mode || '644').slice(-3), 8);
  const hasDir = names.some(n => { const i = getItem(n); return i && i.type === 'dir'; });
  let rec = false;
  const wrap = h('div');
  const oct = h('div', 'octal');
  const grid = h('div');
  const btns = [];
  const refresh = () => {
    const s = m.toString(8).padStart(3, '0');
    oct.textContent = s;
    oct.append(h('small', null, rwx(s)));
    btns.forEach(b => b.el.classList.toggle('on', !!(m & b.bit)));
  };
  [['Pemilik', 6], ['Grup', 3], ['Lainnya', 0]].forEach(([lab, sh]) => {
    const row = h('div', 'perm');
    row.append(h('span', null, lab));
    [['r', 4], ['w', 2], ['x', 1]].forEach(([t, v]) => {
      const b = h('button', 'pb', t);
      b.type = 'button';
      const bit = v << sh;
      b.onclick = () => { m ^= bit; refresh(); };
      btns.push({ el: b, bit });
      row.append(b);
    });
    grid.append(row);
  });
  wrap.append(oct, grid);
  const items = [{ node: wrap }];
  if (hasDir) {
    const r = h('div', 'fsrow');
    r.append(h('span', null, 'Terapkan ke isi folder'));
    const sw = h('button', 'sw');
    sw.type = 'button';
    sw.onclick = () => { rec = !rec; sw.classList.toggle('on', rec); };
    r.append(sw);
    items.push({ node: r });
  }
  const go2 = h('button', 'prim', 'Terapkan');
  go2.type = 'button';
  go2.onclick = async () => {
    closeSilent();
    const res = await run(() => api('POST', '/chmod', { paths: names.map(full), mode: m.toString(8).padStart(3, '0'), recursive: rec }));
    if (!res) return;
    report(res, 'diubah izinnya');
    await reload();
  };
  items.push({ node: go2 });
  refresh();
  sheet('Izin akses • ' + (names.length === 1 ? names[0] : names.length + ' item'), items, { cancel: 'Batal' });
}

function selMore() {
  const names = [...S.sel];
  const its = names.map(getItem).filter(Boolean);
  const items = [];
  if (names.length === 1) items.push({ label: 'Ubah nama', icon: 'drive_file_rename_outline', fn: () => opRename(names[0]) });
  items.push({ label: 'Izin akses', icon: 'lock', fn: () => opChmod(names) });
  if (its.length && its.every(i => kindOf(i).k === 'zip')) items.push({ label: 'Ekstrak di sini', icon: 'unarchive', fn: () => opUnzip(names) });
  if (names.length === 1) {
    if (its[0].type !== 'dir') items.push({ label: 'Unduh', icon: 'download', fn: () => opDownload(names[0]) });
    items.push({ label: 'Info', icon: 'info', fn: () => opInfo(names[0]) });
  }
  sheet(names.length + ' item dipilih', items);
}

function pickUpload() {
  const inp = $('#fileInp');
  inp.value = '';
  inp.click();
}
function progressDialog(title, onCancel) {
  const bar = h('div', 'prog');
  const fill = h('i');
  bar.append(fill);
  const pct = h('div', 'dlg-msg', '0%');
  const extra = h('div');
  extra.append(bar, pct);
  let done = false;
  dialog({ title, extra, cancelVal: null, buttons: [{ label: 'Batal', val: null, cls: 'red' }] }).then(() => { if (!done) onCancel(); });
  return {
    set(p) { fill.style.width = Math.round(p * 100) + '%'; pct.textContent = Math.round(p * 100) + '%'; },
    close() { if (!done) { done = true; closeOv(); } }
  };
}
async function startUpload(files) {
  const have = new Set(S.items.map(i => i.name));
  const dup = files.filter(f => have.has(f.name));
  let overwrite = false;
  if (dup.length) {
    const c = await dialog({
      title: 'File sudah ada', msg: dup.length + ' file bernama sama sudah ada di folder ini.', col: true, cancelVal: 'x',
      buttons: [{ label: 'Timpa', val: 'ow', cls: 'red' }, { label: 'Lewati yang sama', val: 'skip' }, { label: 'Batal', val: 'x' }]
    });
    if (c === 'x') return;
    if (c === 'ow') overwrite = true;
    else files = files.filter(f => !have.has(f.name));
    if (!files.length) return;
  }
  const xhr = new XMLHttpRequest();
  const ui = progressDialog('Mengunggah ' + files.length + ' file', () => xhr.abort());
  xhr.open('POST', '/api/upload?path=' + enc(S.path) + (overwrite ? '&overwrite=1' : ''));
  xhr.setRequestHeader('Authorization', 'Bearer ' + S.token);
  xhr.upload.onprogress = e => { if (e.lengthComputable) ui.set(e.loaded / e.total); };
  xhr.onload = () => {
    ui.close();
    let r = null;
    try { r = JSON.parse(xhr.responseText); } catch (e) { /* abaikan */ }
    if (xhr.status === 401) { doLogout('Sesi habis, masuk lagi'); return; }
    if (xhr.status >= 400 || !r) toast((r && r.error) || 'Upload gagal', 'err');
    else report(r, 'diunggah');
    setTimeout(reload, 350);
  };
  xhr.onerror = () => { ui.close(); toast('Upload gagal, koneksi putus', 'err'); };
  const fd = new FormData();
  files.forEach(f => fd.append('files', f, f.name));
  xhr.send(fd);
}

const MODES = {
  sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  jsx: 'javascript', json: { name: 'javascript', json: true }, ts: 'text/typescript', tsx: 'text/typescript',
  php: 'application/x-httpd-php', go: 'go', html: 'htmlmixed', htm: 'htmlmixed', css: 'css', xml: 'xml', svg: 'xml',
  md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml', sql: 'sql', c: 'text/x-csrc', h: 'text/x-csrc',
  cpp: 'text/x-c++src', cc: 'text/x-c++src', hpp: 'text/x-c++src', java: 'text/x-java', kt: 'text/x-kotlin',
  rs: 'rust', lua: 'lua', rb: 'ruby', pl: 'perl', ini: 'properties', conf: 'properties', env: 'properties',
  properties: 'properties', service: 'properties', toml: 'toml', diff: 'diff', patch: 'diff', cs: 'text/x-csharp',
  scss: 'text/x-scss', less: 'text/x-less'
};
function modeFor(name, text) {
  const n = name.toLowerCase();
  const ext = n.includes('.') ? n.split('.').pop() : '';
  if (n === 'dockerfile') return 'dockerfile';
  if (n === 'nginx.conf') return 'nginx';
  if (/^(\.?bashrc|\.?profile|\.zshrc|\.bash_\w+|makefile)$/.test(n)) return 'shell';
  if (MODES[ext]) return MODES[ext];
  const first = (text || '').slice(0, 80).split('\n')[0];
  if (/^#!.*\b(ba|z|k)?sh\b/.test(first)) return 'shell';
  if (/^#!.*python/.test(first)) return 'python';
  if (/^#!.*node/.test(first)) return 'javascript';
  if (/^<\?php/.test(first)) return 'application/x-httpd-php';
  return null;
}

async function openEditor(name, copilotChatId) {
  const fp = full(name);
  const d = await run(() => api('GET', '/read?path=' + enc(fp)));
  if (!d) return false;
  const ext = name.includes('.') ? name.split('.').pop().toUpperCase() : 'TEKS';
  const pg = h('div', 'page');
  pg.style.setProperty('--fs', LS.get('vpsacc_fs', '14') + 'px');
  const head = h('div', 'page-head');
  const row = h('div', 'page-row');
  const bClose = ib('close');
  const title = h('div', 'page-title');
  const tb = h('b', null, name);
  const ts = h('small', null, ext);
  title.append(tb, ts);
  const bFind = ib('search');
  const bCopilot = ib('smart_toy');
  bCopilot.title = 'Edit dengan Copilot';
  const bSet = ib('tune');
  const isMd = /\.(md|markdown)$/i.test(name);
  const bMd = isMd ? ib('visibility') : null;
  const bSave = h('button', 'savebtn', 'Simpan');
  bSave.type = 'button';
  if (bMd) row.append(bClose, title, bMd, bFind, bCopilot, bSet, bSave);
  else row.append(bClose, title, bFind, bCopilot, bSet, bSave);
  head.append(row);
  const find = h('div', 'findbar hidden');
  const fi = h('input');
  fi.placeholder = 'Cari di file…';
  fi.autocapitalize = 'off';
  fi.autocomplete = 'off';
  const fUp = ib('keyboard_arrow_up');
  const fDn = ib('keyboard_arrow_down');
  const fX = ib('close');
  find.append(fi, fUp, fDn, fX);
  const wrap = h('div', 'cmwrap');
  const preview = isMd ? h('div', 'md-preview hidden') : null;
  const editorCopilot = h('div', 'editor-copilot hidden');
  const editorMode = h('select', 'editor-copilot-mode');
  editorMode.setAttribute('aria-label', 'Mode edit Copilot');
  [['patch', 'Patch per blok (default)'], ['full', 'Tulis ulang kode penuh']].forEach(([value, label]) => {
    const option = h('option');
    option.value = value;
    option.textContent = label;
    editorMode.append(option);
  });
  const editorPrompt = h('textarea', 'editor-copilot-input');
  editorPrompt.rows = 2;
  editorPrompt.placeholder = 'Jelaskan perubahan yang diinginkan…';
  editorPrompt.setAttribute('aria-label', 'Instruksi untuk Copilot');
  const editorSend = h('button', 'editor-copilot-send');
  editorSend.type = 'button';
  editorSend.title = 'Kirim';
  editorSend.setAttribute('aria-label', 'Kirim');
  editorSend.append(h('span', 'ms', 'send'));
  const editorCopilotStatus = h('span', 'editor-copilot-status');
  editorCopilot.append(editorMode, editorPrompt, editorSend, editorCopilotStatus);
  const keys = h('div', 'keys');
  if (preview) pg.append(head, find, wrap, preview, editorCopilot, keys);
  else pg.append(head, find, wrap, editorCopilot, keys);

  let wrapOn = LS.get('vpsacc_wrap', '0') === '1';
  let ed;
  if (window.CodeMirror) {
    const cm = window.CodeMirror(wrap, {
      value: d.content, mode: modeFor(name, d.content), theme: 'ios', lineNumbers: true, lineWrapping: wrapOn,
      tabSize: 2, indentUnit: 2, indentWithTabs: false, matchBrackets: true, autoCloseBrackets: true, styleActiveLine: true,
      extraKeys: {
        Tab: c => (c.somethingSelected() ? c.indentSelection('add') : c.execCommand('insertSoftTab')),
        'Shift-Tab': c => c.indentSelection('subtract'),
        'Ctrl-S': () => save(), 'Cmd-S': () => save()
      }
    });
    ed = {
      get: () => cm.getValue(), focus: () => cm.focus(), insert: t => cm.replaceSelection(t, 'end'),
      set: t => cm.setValue(t), append: t => cm.replaceRange(t, cm.posFromIndex(cm.getValue().length)),
      replaceExact: (search, replacement) => {
        const source = cm.getValue();
        const first = source.indexOf(search);
        if (first < 0 || source.indexOf(search, first + 1) >= 0) {
          throw new Error(first < 0 ? 'Patch dilewati: teks acuan tidak ditemukan.' : 'Patch dilewati: teks acuan tidak unik.');
        }
        const from = cm.posFromIndex(first);
        const to = cm.posFromIndex(first + search.length);
        cm.operation(() => {
          cm.replaceRange(replacement, from, to, '+copilot');
          const end = cm.posFromIndex(first + replacement.length);
          cm.setCursor(end);
          cm.scrollIntoView({ from, to: end }, 90);
          if (replacement.length) {
            const mark = cm.markText(from, end, { className: 'copilot-edit-highlight' });
            setTimeout(() => mark.clear(), 1800);
          }
        });
        return true;
      },
      clear: () => cm.setValue(''),
      undo: () => cm.undo(), redo: () => cm.redo(), left: () => cm.execCommand('goCharLeft'), right: () => cm.execCommand('goCharRight'),
      tab: () => (cm.somethingSelected() ? cm.indentSelection('add') : cm.execCommand('insertSoftTab')),
      mark: () => cm.changeGeneration(), clean: g => cm.isClean(g),
      onChange: f => cm.on('change', f), onCursor: f => cm.on('cursorActivity', f),
      cursor: () => cm.getCursor(), refresh: () => cm.refresh(), wrap: on => cm.setOption('lineWrapping', on),
      selected: () => cm.getSelection(),
      find: (q, back) => {
        const opts = { caseFold: true };
        const last = cm.lastLine();
        let cur = cm.getSearchCursor(q, back ? cm.getCursor('from') : cm.getCursor('to'), opts);
        let hit = back ? cur.findPrevious() : cur.findNext();
        if (!hit) {
          cur = cm.getSearchCursor(q, back ? { line: last, ch: cm.getLine(last).length } : { line: 0, ch: 0 }, opts);
          hit = back ? cur.findPrevious() : cur.findNext();
        }
        if (!hit) return false;
        cm.setSelection(cur.from(), cur.to());
        cm.scrollIntoView({ from: cur.from(), to: cur.to() }, 90);
        return true;
      }
    };
  } else {
    const ta = h('textarea', 'fb');
    ta.value = d.content;
    ta.spellcheck = false;
    ta.style.whiteSpace = wrapOn ? 'pre-wrap' : 'pre';
    wrap.append(ta);
    ed = {
      get: () => ta.value, focus: () => ta.focus(),
      insert: t => { ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); },
      set: t => { ta.value = t; ta.dispatchEvent(new Event('input')); },
      append: t => { ta.setRangeText(t, ta.value.length, ta.value.length, 'end'); ta.dispatchEvent(new Event('input')); },
      replaceExact: (search, replacement) => {
        const first = ta.value.indexOf(search);
        if (first < 0 || ta.value.indexOf(search, first + 1) >= 0) {
          throw new Error(first < 0 ? 'Patch dilewati: teks acuan tidak ditemukan.' : 'Patch dilewati: teks acuan tidak unik.');
        }
        ta.setRangeText(replacement, first, first + search.length, 'end');
        ta.dispatchEvent(new Event('input'));
        const line = ta.value.slice(0, first + replacement.length).split('\n').length - 1;
        const lineHeight = Number.parseFloat(getComputedStyle(ta).lineHeight) || 20;
        ta.scrollTop = Math.max(0, line * lineHeight - ta.clientHeight / 3);
        return true;
      },
      clear: () => { ta.value = ''; ta.dispatchEvent(new Event('input')); },
      undo: () => document.execCommand('undo'), redo: () => document.execCommand('redo'),
      left: () => { ta.selectionStart = ta.selectionEnd = Math.max(0, ta.selectionStart - 1); },
      right: () => { ta.selectionStart = ta.selectionEnd = ta.selectionEnd + 1; },
      tab: () => ed.insert('  '), mark: () => ta.value, clean: g => ta.value === g,
      onChange: f => ta.addEventListener('input', f), onCursor: f => ta.addEventListener('keyup', f),
      cursor: () => { const v = ta.value.slice(0, ta.selectionStart).split('\n'); return { line: v.length - 1, ch: v[v.length - 1].length }; },
      refresh: () => {}, wrap: on => { ta.style.whiteSpace = on ? 'pre-wrap' : 'pre'; },
      selected: () => ta.value.slice(ta.selectionStart, ta.selectionEnd),
      find: (q, back) => {
        const v = ta.value.toLowerCase();
        const qq = q.toLowerCase();
        let i = back ? v.lastIndexOf(qq, ta.selectionStart - 1) : v.indexOf(qq, ta.selectionEnd);
        if (i < 0) i = back ? v.lastIndexOf(qq) : v.indexOf(qq);
        if (i < 0) return false;
        ta.focus();
        ta.setSelectionRange(i, i + q.length);
        return true;
      }
    };
  }

  let base = ed.mark();
  let dirty = false;
  let discard = false;
  let saving = false;
  const upd = () => {
    const nd = !ed.clean(base);
    if (nd !== dirty) {
      dirty = nd;
      bSave.classList.toggle('on', dirty);
      tb.textContent = (dirty ? '• ' : '') + name;
    }
  };
  const info = () => { const c = ed.cursor(); ts.textContent = ext + ' • Baris ' + (c.line + 1) + ', Kol ' + (c.ch + 1); };
  ed.onChange(upd);
  ed.onCursor(info);
  async function save() {
    if (saving || !dirty) return true;
    saving = true;
    const g = ed.mark();
    const content = ed.get();
    const r = await run(() => api('PUT', '/write', { path: fp, content }));
    saving = false;
    if (!r) return false;
    base = g;
    upd();
    const it = getItem(name);
    if (it) {
      it.size = typeof r.size === 'number' ? r.size : new TextEncoder().encode(content).length;
      it.mtime = Date.now();
      render();
    }
    toast('Tersimpan');
    return true;
  }
  bSave.onclick = save;
  bClose.onclick = () => closeOv();

  // markdown preview (marked.js)
  let mdPreview = false;
  const renderMd = () => {
    if (!preview) return;
    const src = ed.get();
    let html = '';
    try {
      if (window.marked && typeof window.marked.parse === 'function') html = window.marked.parse(src, { async: false });
      else if (window.marked) html = window.marked(src);
      else html = '<pre>' + escHtml(src) + '</pre>';
    } catch (e) {
      html = '<pre>' + escHtml(src) + '</pre>';
    }
    preview.innerHTML = html;
  };
  const setMdMode = (previewOn) => {
    if (!isMd || !preview || !bMd) return;
    mdPreview = !!previewOn;
    wrap.classList.toggle('hidden', mdPreview);
    preview.classList.toggle('hidden', !mdPreview);
    keys.classList.toggle('hidden', mdPreview);
    find.classList.add('hidden');
    bSave.classList.toggle('hidden', mdPreview);
    bFind.classList.toggle('hidden', mdPreview);
    bSet.classList.toggle('hidden', mdPreview);
    bMd.firstChild.textContent = mdPreview ? 'edit' : 'visibility';
    bMd.title = mdPreview ? 'Edit teks' : 'Preview markdown';
    ts.textContent = mdPreview ? 'PREVIEW' : ext;
    if (mdPreview) renderMd();
    else {
      try { ed.refresh(); ed.focus(); } catch (e) {}
      info();
    }
  };
  if (bMd) {
    bMd.title = 'Preview markdown';
    bMd.onclick = () => setMdMode(!mdPreview);
    // default preview buat file .md
    setTimeout(() => setMdMode(true), 0);
  }

  let editorCopilotActive = false;
  let editorClosed = false;
  let editorChatId = copilotChatId || null;
  const updateEditorCopilot = () => {
    editorPrompt.disabled = editorCopilotActive;
    editorMode.disabled = editorCopilotActive;
    editorSend.disabled = editorCopilotActive || !editorPrompt.value.trim();
    bCopilot.title = editorCopilotActive ? 'Copilot sedang bekerja' : 'Edit dengan Copilot';
  };
  editorPrompt.addEventListener('input', updateEditorCopilot);
  const sendEditorCopilot = async () => {
    const prompt = editorPrompt.value.trim();
    if (!prompt || editorCopilotActive) return;
    const mode = editorMode.value;
    editorCopilotActive = true;
    editorCopilotStatus.textContent = 'Menghubungkan ke chat…';
    updateEditorCopilot();
    try {
      if (!editorChatId) {
        const chat = await api('POST', '/copilot/chats/for-directory', { path: fp });
        editorChatId = chat.id;
      }
      setActiveCopilotChat(editorChatId);
      const started = await api('POST', '/copilot/chats/' + encodeURIComponent(editorChatId) + '/editor', {
        path: fp, content: ed.get(), prompt, mode
      });
      editorPrompt.value = '';
      updateEditorCopilot();
      editorCopilotStatus.textContent = 'Copilot sedang mengetik…';
      let after = started.after || 0;
      let began = false;
      let patchCount = 0;
      let patchBuffer = '';
      let patchStream = '';
      const appliedPatchIds = new Set();
      let finished = false;
      let editorFailed = false;
      const applyPatchLine = line => {
        const source = line.trim();
        if (!source) return;
        try {
          const patch = JSON.parse(source);
          if (!patch || !Number.isSafeInteger(patch.id) || patch.id < 1 ||
              typeof patch.find !== 'string' || !patch.find ||
              typeof patch.replace !== 'string') {
            throw new Error('Format patch Copilot tidak valid.');
          }
          if (appliedPatchIds.has(patch.id)) return;
          ed.replaceExact(patch.find, patch.replace);
          appliedPatchIds.add(patch.id);
          patchCount++;
          began = true;
          upd();
          editorCopilotStatus.textContent = 'Menerapkan patch ' + patchCount + '…';
        } catch (e) {
          editorFailed = true;
          toast(e.message || 'Patch Copilot gagal diterapkan', 'err');
        }
      };
      const consumePatchText = (text, flush = false) => {
        patchBuffer += text;
        const lines = patchBuffer.split('\n');
        patchBuffer = lines.pop() || '';
        lines.forEach(applyPatchLine);
        if (flush && patchBuffer.trim()) {
          applyPatchLine(patchBuffer);
          patchBuffer = '';
        }
      };
      while (!finished && !editorClosed) {
        try {
          const result = await api('GET', '/copilot/chats/' + encodeURIComponent(editorChatId) + '/events?after=' + after);
          after = result.next;
          (result.events || []).forEach(event => {
            const data = event.data || {};
            if (event.type === (mode === 'patch' ? 'editor_patch_delta' : 'assistant_delta') && data.text) {
              if (mode === 'patch') {
                patchStream += data.text;
                consumePatchText(data.text);
              } else {
                if (!began) { ed.clear(); began = true; }
                ed.append(data.text);
                upd();
              }
            } else if (event.type === (mode === 'patch' ? 'editor_patch_final' : 'assistant_final') &&
                typeof data.content === 'string' && data.content) {
              if (mode === 'patch') {
                if (data.content !== patchStream) {
                  patchBuffer = '';
                  patchStream = data.content;
                  consumePatchText(data.content);
                }
                consumePatchText('', true);
              } else {
                if (ed.get() !== data.content) ed.set(data.content);
                began = true;
                upd();
              }
            } else if (event.type === 'error') {
              editorFailed = true;
              toast(data.message || 'Copilot gagal mengedit file', 'err');
            } else if (event.type === 'turn_end') {
              finished = true;
            }
          });
          if (!result.running) finished = true;
        } catch (e) {
          editorFailed = true;
          toast(e.message || 'Koneksi Copilot terputus', 'err');
          finished = true;
        }
        if (!finished && !editorClosed) await new Promise(resolve => setTimeout(resolve, 220));
      }
      if (!began && !editorFailed) {
        editorFailed = true;
        toast(mode === 'patch' ? 'Copilot tidak menghasilkan patch yang dapat diterapkan' : 'Copilot tidak menghasilkan teks', 'err');
      }
      if (!editorFailed && !editorClosed) toast('Selesai • periksa perubahan lalu Simpan');
      else if (patchCount && !editorClosed) toast(patchCount + ' patch diterapkan; sebagian patch gagal.', 'err');
    } catch (e) {
      toast(e.message || 'Permintaan editor gagal dikirim', 'err');
    } finally {
      editorCopilotActive = false;
      editorCopilotStatus.textContent = '';
      updateEditorCopilot();
      if (!editorClosed) {
        upd();
        info();
      }
    }
  };
  bCopilot.onclick = async () => {
    if (mdPreview) setMdMode(false);
    if (editorCopilotActive) return;
    editorCopilot.classList.toggle('hidden');
    if (!editorCopilot.classList.contains('hidden')) {
      editorPrompt.focus();
      updateEditorCopilot();
    } else {
      return;
    }
  };
  editorSend.onclick = sendEditorCopilot;
  editorPrompt.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    const mobile = window.matchMedia('(pointer: coarse)').matches || window.innerWidth <= 680;
    if (!mobile) {
      event.preventDefault();
      sendEditorCopilot();
    }
  });
  updateEditorCopilot();

  const doFind = back => {
    const q = fi.value;
    if (!q) return;
    if (!ed.find(q, back)) toast('Tidak ditemukan', 'err');
  };
  bFind.onclick = () => {
    find.classList.toggle('hidden');
    if (!find.classList.contains('hidden')) {
      const s = ed.selected();
      if (s && s.length < 80 && s.indexOf('\n') < 0) fi.value = s;
      fi.focus();
      fi.select();
    }
  };
  fX.onclick = () => find.classList.add('hidden');
  fUp.onclick = () => doFind(true);
  fDn.onclick = () => doFind(false);
  fi.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doFind(false); } });

  bSet.onclick = () => {
    let fs = +LS.get('vpsacc_fs', '14');
    const fsrow = h('div', 'fsrow');
    fsrow.append(h('span', null, 'Ukuran huruf'));
    const st = h('div', 'stepper');
    const mi = h('button', null, 'A−');
    const pl = h('button', null, 'A+');
    const val = h('b', null, String(fs));
    mi.type = pl.type = 'button';
    const apply = n => {
      fs = Math.max(10, Math.min(28, n));
      val.textContent = String(fs);
      LS.set('vpsacc_fs', String(fs));
      pg.style.setProperty('--fs', fs + 'px');
      ed.refresh();
    };
    mi.onclick = () => apply(fs - 1);
    pl.onclick = () => apply(fs + 1);
    st.append(mi, val, pl);
    fsrow.append(st);
    const wrow = h('div', 'fsrow');
    wrow.append(h('span', null, 'Bungkus baris'));
    const sw = h('button', 'sw' + (wrapOn ? ' on' : ''));
    sw.type = 'button';
    sw.onclick = () => {
      wrapOn = !wrapOn;
      sw.classList.toggle('on', wrapOn);
      LS.set('vpsacc_wrap', wrapOn ? '1' : '0');
      ed.wrap(wrapOn);
    };
    wrow.append(sw);
    sheet('Pengaturan editor', [{ node: fsrow }, { node: wrow }]);
  };

  const addKey = (label, fn, cls) => {
    const b = h('button', 'key' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    if (label.indexOf('#') === 0) b.append(ic(label.slice(1)));
    else b.textContent = label;
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', fn);
    keys.append(b);
  };
  addKey('#keyboard_tab', () => ed.tab());
  addKey('#keyboard_arrow_left', () => ed.left());
  addKey('#keyboard_arrow_right', () => ed.right());
  addKey('#undo', () => ed.undo());
  addKey('#redo', () => ed.redo());
  '{}()[]<>;:="\'/\\|&$#!?~_-+*%.,@'.split('').forEach((c, i) => addKey(c, () => ed.insert(c), i === 0 ? 'gap' : ''));

  const vv = window.visualViewport;
  const fit = () => { pg.style.height = vv.height + 'px'; pg.style.top = vv.offsetTop + 'px'; ed.refresh(); };
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }

  const ask = async () => {
    const c = await dialog({
      title: 'Simpan perubahan?', msg: name, col: true, cancelVal: 'stay',
      buttons: [{ label: 'Simpan', val: 'save', cls: 'b' }, { label: 'Buang perubahan', val: 'drop', cls: 'red' }, { label: 'Lanjut edit', val: 'stay' }]
    });
    if (c === 'drop') { discard = true; closeOv(); }
    else if (c === 'save') { if (await save()) closeOv(); }
  };
  openOv(pg, {
    dirty: () => dirty && !discard,
    ask,
    onhide: () => {
      editorClosed = true;
      if (vv) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); }
    }
  });
  setTimeout(() => ed.refresh(), 320);
  return true;
}

async function openPreview(it) {
  const t = await run(() => api('POST', '/ticket', { path: full(it.name), inline: true }));
  if (!t) return;
  const k = kindOf(it).k;
  const pg = h('div', 'page dark');
  const head = h('div', 'page-head');
  const row = h('div', 'page-row');
  const bClose = ib('close');
  const title = h('div', 'page-title');
  title.append(h('b', null, it.name), h('small', null, fmtSize(it.size)));
  const bDl = ib('download');
  bClose.onclick = () => closeOv();
  bDl.onclick = () => opDownload(it.name);
  row.append(bClose, title, bDl);
  head.append(row);
  const body = h('div', 'pv');
  let m;
  if (k === 'img') { m = h('img'); m.alt = it.name; }
  else if (k === 'video') { m = h('video'); m.controls = true; m.playsInline = true; }
  else { m = h('audio'); m.controls = true; }
  m.src = t.url;
  body.append(m);
  pg.append(head, body);
  openOv(pg, { onhide: () => { if (m.pause) m.pause(); } });
}

function openSearch() {
  const pg = h('div', 'page');
  const head = h('div', 'page-head');
  const row = h('div', 'page-row');
  const box = h('div', 'sbox');
  const inp = h('input');
  inp.type = 'search';
  inp.placeholder = 'Cari nama / *.ext / pola';
  inp.autocapitalize = 'off';
  inp.autocomplete = 'off';
  box.append(ic('search'), inp);
  const cancel = h('button', 'nbtn txt', 'Batal');
  cancel.type = 'button';
  cancel.onclick = () => closeOv();
  row.append(box, cancel);
  head.append(row);

  const filters = h('div', 'sfilters');
  const onlyHere = h('label', 'sfilter');
  const onlyHereCb = h('input');
  onlyHereCb.type = 'checkbox';
  onlyHere.append(onlyHereCb, document.createTextNode(' Hanya folder ini'));
  const typeWrap = h('div', 'sfilter-types');
  const typeDefs = [
    ['all', 'Semua'], ['dir', 'Folder'], ['image', 'Gambar'], ['video', 'Video'],
    ['audio', 'Audio'], ['archive', 'Arsip'], ['doc', 'Dokumen'], ['code', 'Kode']
  ];
  const typeState = { value: 'all' };
  typeDefs.forEach(([val, lab]) => {
    const b = h('button', 'sfilter-chip' + (val === 'all' ? ' on' : ''), lab);
    b.type = 'button';
    b.onclick = () => {
      typeState.value = val;
      typeWrap.querySelectorAll('.sfilter-chip').forEach(x => x.classList.toggle('on', x === b));
      doSearch();
    };
    typeWrap.append(b);
  });
  filters.append(onlyHere, typeWrap);

  const res = h('div', 'sres');
  const stat = txt => { res.textContent = ''; res.append(h('div', 'sstat', txt)); };
  stat('Ketik nama, pola (*.log), atau pilih filter jenis file.');
  pg.append(head, filters, res);

  const showResults = d => {
    res.textContent = '';
    if (!d.items.length) { stat('Tidak ada hasil untuk "' + d.q + '"'); return; }
    const g = h('div', 'group');
    d.items.forEach(it => {
      const k = kindOf(it);
      const r = h('div', 'row');
      const box2 = h('div', 'ico');
      box2.style.background = k.color;
      box2.append(ic(k.icon));
      const main = h('div', 'rmain');
      main.append(h('div', 'rname', it.name), h('div', 'rmeta', it.dir + (it.size != null ? ' · ' + fmtSize(it.size) : '')));
      r.append(box2, main);
      r.onclick = () => {
        closeSilent();
        if (it.type === 'dir') go(it.path);
        else if (it.dir === S.path) { S.flash = it.name; render(); }
        else { S.flash = it.name; go(it.dir); }
      };
      g.append(r);
    });
    res.append(g);
    if (d.truncated) res.append(h('div', 'sstat', 'Hasil dibatasi, persempit kata kunci'));
  };

  let timer = null;
  let ctl = null;
  function doSearch() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = inp.value.trim();
      if (ctl) ctl.abort();
      if (!q && typeState.value === 'all') {
        stat('Ketik nama, pola (*.log), atau pilih filter jenis file.');
        return;
      }
      ctl = new AbortController();
      stat('Mencari…');
      const params = new URLSearchParams();
      params.set('path', S.path);
      params.set('q', q || '*');
      if (onlyHereCb.checked) params.set('depth', '1');
      if (typeState.value !== 'all') params.set('type', typeState.value);
      try {
        showResults(await api('GET', '/search?' + params.toString(), undefined, { signal: ctl.signal }));
      } catch (e) {
        if (e.name !== 'AbortError') stat(e.message);
      }
    }, 320);
  }
  inp.addEventListener('input', doSearch);
  onlyHereCb.addEventListener('change', doSearch);
  openOv(pg, { onhide: () => { if (ctl) ctl.abort(); } });
  setTimeout(() => inp.focus(), 330);
}

function sortSheet() {
  const set = v => () => { S.sort = v; LS.set('vpsacc_sort', v); render(); };
  sheet('Urutkan berdasarkan', [
    { label: 'Nama', icon: 'sort_by_alpha', tick: S.sort === 'name', fn: set('name') },
    { label: 'Terbaru diubah', icon: 'schedule', tick: S.sort === 'date', fn: set('date') },
    { label: 'Ukuran terbesar', icon: 'data_usage', tick: S.sort === 'size', fn: set('size') }
  ]);
}
async function serverInfo() {
  const d = await run(() => api('GET', '/ping'));
  if (!d) return;
  const gb = n => (n / 1073741824).toFixed(2).replace('.', ',') + ' GB';
  const up = Math.floor(d.uptime / 3600);
  const rows = [
    { kv: ['Hostname', d.hostname] }, { kv: ['Area akses', d.full ? '/ (penuh)' : d.scope] },
    { kv: ['Sistem', d.platform] }, { kv: ['Node', d.node] },
    { kv: ['Aktif', up >= 24 ? Math.floor(up / 24) + ' hari ' + (up % 24) + ' jam' : up + ' jam'] },
    { kv: ['Beban CPU', d.load.map(x => x.toFixed(2)).join(' / ')] },
    { kv: ['RAM bebas', gb(d.mem.free) + ' dari ' + gb(d.mem.total)] }
  ];
  if (d.disk) rows.push({ kv: ['Disk bebas', gb(d.disk.free) + ' dari ' + gb(d.disk.total)] });
  sheet('Info server', rows);
}
function menuSheet() {
  sheet(null, [
    { label: 'Urutkan', icon: 'sort', fn: sortSheet },
    {
      label: S.hidden ? 'Sembunyikan file tersembunyi' : 'Tampilkan file tersembunyi', icon: S.hidden ? 'visibility_off' : 'visibility',
      fn: () => { S.hidden = !S.hidden; LS.set('vpsacc_hidden', S.hidden ? '1' : '0'); render(); }
    },
    { label: 'Segarkan', icon: 'refresh', fn: () => reload() },
    { label: 'Terminal', icon: 'terminal', fn: () => setView('terminal') },
    { label: 'Pantau proses', icon: 'monitor_heart', fn: () => setView('processes') },
    { label: 'Package manager', icon: 'inventory_2', fn: () => setView('packages') },
    { label: 'Proses skrip lama', icon: 'code', fn: jobsSheet },
    { label: 'File publik', icon: 'public', fn: openPublicFiles },
    { label: 'Tampilan: ' + themeName(), icon: themeIcon(), fn: themeSheet },
    { label: 'Info server', icon: 'dns', fn: serverInfo },
    ...(installEv ? [{ label: 'Pasang aplikasi', icon: 'install_mobile', fn: doInstall }] : []),
    { label: 'Keluar', icon: 'logout', red: true, fn: () => doLogout() }
  ]);
}
function addSheet() {
  sheet('Buat di ' + baseOf(S.path), [
    { label: 'Folder baru', icon: 'create_new_folder', fn: opNewFolder },
    { label: 'File baru', icon: 'note_add', fn: opNewFile },
    { label: 'Unggah file', icon: 'upload_file', fn: pickUpload }
  ]);
}

function showLogin(msg) {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#lgErr').textContent = msg || '';
  $('#lgToken').value = '';
}
function showApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
}
async function doLogin() {
  const t = $('#lgToken').value.trim();
  if (!t) return;
  $('#lgErr').textContent = '';
  busy(1);
  try {
    S.token = t;
    const d = await api('GET', '/ping', undefined, { quiet: true });
    LS.set('vpsacc_token', t);
    S.sys = d;
    S.scope = d.scope;
    showApp();
    startAt(hashDec() || S.scope);
  } catch (e) {
    S.token = '';
    $('#lgErr').textContent = e.status === 401 ? 'Token salah' : e.message;
  } finally {
    busy(-1);
  }
}
function doLogout(msg) {
  S.token = '';
  LS.del('vpsacc_token');
  S.path = '';
  S.items = [];
  S.clip = null;
  if (processPollTimer) { clearInterval(processPollTimer); processPollTimer = null; }
  if (CP.pollTimer) { clearInterval(CP.pollTimer); CP.pollTimer = null; }
  if (CP.loginPollTimer) { clearInterval(CP.loginPollTimer); CP.loginPollTimer = null; }
  CP.loginJobId = null;
  webTerminals.forEach(t => {
    try { t.ws.close(1000, 'logout'); } catch (e) { /* abaikan */ }
    try { t.term.dispose(); } catch (e) { /* abaikan */ }
    try { t.host.remove(); } catch (e) { /* abaikan */ }
  });
  webTerminals.length = 0;
  activeWebTerminalId = null;
  termModifiers = { ctrl: false, alt: false };
  closeAllOv();
  showLogin(msg);
}


// Terminal emulator xterm.js dengan satu PTY dan satu WebSocket per session.
const webTerminals = [];
let activeWebTerminalId = null;
let terminalSequence = 0;
let termModifiers = { ctrl: false, alt: false };
let processData = [];
let processSnapshot = null;
let processFilter = 'all';
let processPollTimer = null;
let processLoading = false;

function activeWebTerminal() {
  return webTerminals.find(t => t.localId === activeWebTerminalId) || null;
}
function terminalStatus(text) { $('#termStatus').textContent = text; }
function updateTerminalTabs() {
  const box = $('#termSessions');
  box.textContent = '';
  webTerminals.forEach(t => {
    const b = h('button', 'term-session' + (t.localId === activeWebTerminalId ? ' active' : ''), t.label);
    b.type = 'button';
    b.title = t.status;
    b.onclick = () => activateWebTerminal(t.localId);
    box.append(b);
  });
  const current = activeWebTerminal();
  $('#termClose').disabled = !current;
  if (!current) terminalStatus('belum ada terminal — tekan + untuk membuat session');
}
let termFontSize = Math.max(8, Math.min(28, parseInt(LS.get('vpsacc_term_fs', '13'), 10) || 13));
function setTerminalFontSize(size, announce) {
  size = Math.round(Math.max(8, Math.min(28, Number(size) || 13)));
  const changed = size !== termFontSize;
  termFontSize = size;
  LS.set('vpsacc_term_fs', String(size));
  webTerminals.forEach(t => {
    try { t.term.options.fontSize = size; } catch (e) {}
  });
  fitActiveWebTerminal();
  if (announce) {
    const t = activeWebTerminal();
    if (t) {
      const cols = t.term ? t.term.cols : '?';
      const rows = t.term ? t.term.rows : '?';
      terminalStatus(size + 'px · grid ' + cols + '×' + rows);
      clearTimeout(setTerminalFontSize._tm);
      setTerminalFontSize._tm = setTimeout(() => {
        if (activeWebTerminal() === t) terminalStatus(t.status);
      }, 1400);
    }
  }
  return changed;
}
function bindTerminalZoom() {
  const el = $('#termXterm');
  if (!el || el._zoomBound) return;
  el._zoomBound = true;
  let pinching = false;
  let startDist = 0;
  let startSize = termFontSize;
  const distOf = touches => {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy) || 1;
  };
  el.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      pinching = true;
      startDist = distOf(e.touches);
      startSize = termFontSize;
    }
  }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (!pinching || e.touches.length !== 2) return;
    e.preventDefault();
    const scale = distOf(e.touches) / startDist;
    // step 0.5-ish via round; rasio sel berubah lewat fontSize + fit
    const next = Math.round(startSize * scale);
    if (next !== termFontSize) setTerminalFontSize(next, true);
  }, { passive: false });
  const endPinch = e => {
    if (e.touches.length < 2) pinching = false;
  };
  el.addEventListener('touchend', endPinch);
  el.addEventListener('touchcancel', endPinch);
  // desktop: ctrl + scroll
  el.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setTerminalFontSize(termFontSize + (e.deltaY < 0 ? 1 : -1), true);
  }, { passive: false });
}
function fitActiveWebTerminal() {
  const t = activeWebTerminal();
  if (!t || S.view !== 'terminal') return;
  requestAnimationFrame(() => {
    try {
      t.fit.fit();
      if (t.ws && t.ws.readyState === WebSocket.OPEN && t.term) {
        const cols = t.term.cols;
        const rows = t.term.rows;
        if (cols > 0 && rows > 0 && (t._lastCols !== cols || t._lastRows !== rows)) {
          t._lastCols = cols;
          t._lastRows = rows;
          try { t.ws.send(JSON.stringify({ type: 'resize', cols, rows })); } catch (e) {}
        }
      }
    } catch (e) { /* terminal belum memiliki ukuran */ }
  });
}
function activateWebTerminal(localId) {
  activeWebTerminalId = localId;
  termModifiers = { ctrl: false, alt: false };
  document.querySelectorAll('.term-key.modifier').forEach(b => b.classList.remove('on'));
  const active = activeWebTerminal();
  webTerminals.forEach(t => { t.host.classList.toggle('active', t === active); });
  updateTerminalTabs();
  if (active) terminalStatus(active.status);
  fitActiveWebTerminal();
}
function setTerminalStatus(t, text) {
  t.status = text;
  if (t.localId === activeWebTerminalId) terminalStatus(text);
  updateTerminalTabs();
}
function sendTerminalInput(data) {
  const t = activeWebTerminal();
  if (!t || !t.ws || t.ws.readyState !== WebSocket.OPEN || !t.ready) return;
  if (typeof data !== 'string' || !data.length) return;
  let payload = data;
  if (termModifiers.ctrl || termModifiers.alt) {
    const first = data.charAt(0);
    let out = '';
    if (termModifiers.alt) out += String.fromCharCode(27);
    if (termModifiers.ctrl) {
      const lower = first.toLowerCase().charCodeAt(0);
      let code = first.charCodeAt(0);
      if (lower >= 97 && lower <= 122) code = lower - 96;
      else if (first === ' ' || first === '@') code = 0;
      else if (first === '[' || first === '{') code = 27;
      else if (first === '\\' || first === '|') code = 28;
      else if (first === ']' || first === '}') code = 29;
      else if (first === '^' || first === '~') code = 30;
      else if (first === '_') code = 31;
      else if (first === '?') code = 127;
      out += String.fromCharCode(code);
      if (data.length > 1) out += data.slice(1);
    } else {
      out += data;
    }
    payload = out;
    termModifiers.ctrl = false;
    termModifiers.alt = false;
    document.querySelectorAll('.term-key.modifier').forEach(b => b.classList.remove('on'));
  }
  try {
    for (let i = 0; i < payload.length; i += 4096) t.ws.send(JSON.stringify({ type: 'input', data: payload.slice(i, i + 4096) }));
  } catch (e) { /* koneksi putus */ }
}
function terminalKey(key) {
  if (key === 'CTRL' || key === 'ALT') {
    const k = key.toLowerCase();
    termModifiers[k] = !termModifiers[k];
    const b = $('#termKeys').querySelector('[data-key="' + key + '"]');
    if (b) b.classList.toggle('on', termModifiers[k]);
    const t = activeWebTerminal();
    if (t) try { t.term.focus(); } catch (e) {}
    return;
  }
  const ESC = String.fromCharCode(27);
  const keys = {
    ESC: ESC,
    TAB: String.fromCharCode(9),
    HOME: ESC + '[H',
    END: ESC + '[F',
    PGUP: ESC + '[5~',
    PGDN: ESC + '[6~',
    UP: ESC + '[A',
    DOWN: ESC + '[B',
    RIGHT: ESC + '[C',
    LEFT: ESC + '[D',
    'C-X': String.fromCharCode(24),
    'C-O': String.fromCharCode(15),
    'C-W': String.fromCharCode(23),
    'C-G': String.fromCharCode(7),
    'C-C': String.fromCharCode(3),
    'C-D': String.fromCharCode(4),
    'C-Z': String.fromCharCode(26),
    'C-L': String.fromCharCode(12),
    'C-R': String.fromCharCode(18),
    'C-U': String.fromCharCode(21),
    'C-K': String.fromCharCode(11),
    'C-Y': String.fromCharCode(25)
  };
  if (keys[key] !== undefined) sendTerminalInput(keys[key]);
  const t = activeWebTerminal();
  if (t) try { t.term.focus(); } catch (e) {}
}

let creatingTerminal = false;
async function createWebTerminalSession(initialCmd) {
  if (creatingTerminal) return;
  if (!window.Terminal || !window.FitAddon || !window.FitAddon.FitAddon) {
    toast('xterm.js gagal dimuat dari CDN', 'err');
    return;
  }
  if (webTerminals.length >= 8) { toast('maksimal 8 terminal aktif', 'err'); return; }
  creatingTerminal = true;
  const ticket = await run(() => api('POST', '/terminal-ticket', {}));
  if (!ticket) { creatingTerminal = false; return; }
  const localId = 'local-' + (++terminalSequence);
  const host = h('div', 'term-instance');
  $('#termXterm').append(host);
  // lineHeight 1 biar hitungan baris TUI (nano/htop/vim) pas sama tinggi sel
  const term = new window.Terminal({
    cursorBlink: true, convertEol: false, scrollback: 5000, allowProposedApi: true,
    fontFamily: "'JetBrains Mono', ui-monospace, Menlo, Consolas, monospace",
    fontSize: termFontSize, lineHeight: 1.0, letterSpacing: 0, theme: {
      background: '#080a0f', foreground: '#e6edf3', cursor: '#f0f6fc', cursorAccent: '#080a0f',
      selectionBackground: '#264f78', black: '#0d1117', red: '#ff7b72', green: '#3fb950',
      yellow: '#d29922', blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4',
      brightBlack: '#6e7681', brightRed: '#ffa198', brightGreen: '#56d364', brightYellow: '#e3b341',
      brightBlue: '#79c0ff', brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#f0f6fc'
    }
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);
  // tampilkan dulu biar fit dapat ukuran nyata
  const t = { localId, label: 'Terminal ' + terminalSequence, host, term, fit, ws: null, status: 'menghubungkan…', ready: false, id: null, initialCmd: initialCmd || null, _lastCols: 0, _lastRows: 0, ro: null };
  webTerminals.push(t);
  activateWebTerminal(localId);
  // tunggu layout 2 frame, lalu ukur
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  let cols = 80, rows = 24;
  try {
    fit.fit();
    cols = Math.max(20, term.cols || 80);
    rows = Math.max(8, term.rows || 24);
  } catch (e) {}
  t._lastCols = cols;
  t._lastRows = rows;
  const wsScheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(wsScheme + '//' + location.host + '/ws/terminal?ticket=' + encodeURIComponent(ticket.ticket) + '&cols=' + cols + '&rows=' + rows);
  t.ws = ws;
  term.writeln('\x1b[90mMenghubungkan ke VPS (' + cols + 'x' + rows + ')…\x1b[0m');
  term.onData(data => sendTerminalInput(data));
  term.onResize(size => {
    if (ws.readyState === WebSocket.OPEN) {
      if (t._lastCols !== size.cols || t._lastRows !== size.rows) {
        t._lastCols = size.cols;
        t._lastRows = size.rows;
        try { ws.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows })); } catch (e) {}
      }
    }
  });
  host.addEventListener('pointerdown', () => { try { term.focus(); } catch (e) {} });
  // pantau perubahan ukuran container (keyboard mobile, rotate, dll)
  if (window.ResizeObserver) {
    t.ro = new ResizeObserver(() => fitActiveWebTerminal());
    t.ro.observe($('#termXterm'));
  }
  // timeout biar user tau kalau stuck
  t.connectTimer = setTimeout(() => {
    if (!t.ready && ws.readyState !== WebSocket.OPEN) {
      setTerminalStatus(t, 'timeout koneksi — coba tutup lalu buka lagi');
      term.writeln('\r\n\x1b[31mTimeout: WebSocket tidak terbuka. Coba tutup tab terminal lalu buka lagi.\x1b[0m');
      try { ws.close(); } catch (e) {}
    } else if (!t.ready) {
      setTerminalStatus(t, 'menunggu shell…');
      term.writeln('\r\n\x1b[33mMasih menunggu shell siap…\x1b[0m');
    }
  }, 8000);
  ws.onopen = () => {
    creatingTerminal = false;
    setTerminalStatus(t, 'terhubung · menyiapkan shell…');
    term.writeln('\x1b[90mWebSocket terbuka, menunggu shell…\x1b[0m');
    try { fit.fit(); } catch (e) {}
    // kirim resize awal
    try {
      const d = { cols: term.cols, rows: term.rows };
      ws.send(JSON.stringify({ type: 'resize', cols: d.cols, rows: d.rows }));
    } catch (e) {}
  };
  ws.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch (e) { return; }
    if (message.type === 'ready') {
      if (t.connectTimer) { clearTimeout(t.connectTimer); t.connectTimer = null; }
      t.id = message.id;
      t.ready = true;
      setTerminalStatus(t, (message.sandbox ? 'mode /root · luar /root read-only' : 'mode full · akses filesystem penuh') + ' · PID ' + message.pid);
      const syncSize = () => {
        try { fit.fit(); } catch (e) {}
        const cols = term.cols, rows = term.rows;
        if (cols > 0 && rows > 0) {
          t._lastCols = cols; t._lastRows = rows;
          try { ws.send(JSON.stringify({ type: 'resize', cols, rows })); } catch (e) {}
        }
      };
      syncSize();
      setTimeout(syncSize, 50);
      setTimeout(syncSize, 200);
      setTimeout(syncSize, 500);
      try { term.focus(); } catch (e) {}
      if (t.initialCmd) {
        setTimeout(() => {
          try { t.ws.send(JSON.stringify({ type: 'input', data: t.initialCmd })); } catch (e) {}
          t.initialCmd = null;
        }, 250);
      }
    } else if (message.type === 'data') {
      term.write(message.data);
    } else if (message.type === 'exit') {
      t.ready = false;
      setTerminalStatus(t, 'shell selesai · exit ' + message.code + (message.signal ? ' · ' + message.signal : ''));
    } else if (message.type === 'error') {
      if (t.connectTimer) { clearTimeout(t.connectTimer); t.connectTimer = null; }
      t.ready = false;
      term.writeln('\r\n\x1b[31m' + message.message + '\x1b[0m');
      setTerminalStatus(t, 'gagal membuat terminal');
      toast(message.message, 'err');
    }
  };
  ws.onerror = () => {
    creatingTerminal = false;
    setTerminalStatus(t, 'koneksi WebSocket gagal');
    term.writeln('\r\n\x1b[31mWebSocket error\x1b[0m');
  };
  ws.onclose = event => {
    creatingTerminal = false;
    t.ready = false;
    if (t.connectTimer) { clearTimeout(t.connectTimer); t.connectTimer = null; }
    if (t.status.indexOf('shell selesai') !== 0 && t.status.indexOf('gagal') !== 0) {
      const why = event.code ? ('kode ' + event.code + (event.reason ? ' · ' + event.reason : '')) : 'tanpa kode';
      setTerminalStatus(t, 'koneksi ditutup · ' + why);
      term.writeln('\r\n\x1b[31mKoneksi ditutup (' + why + ')\x1b[0m');
    }
  };
}

function closeActiveWebTerminal() {
  const t = activeWebTerminal();
  if (!t) return;
  if (t.ro) { try { t.ro.disconnect(); } catch (e) {} t.ro = null; }
  if (t.connectTimer) { clearTimeout(t.connectTimer); t.connectTimer = null; }
  try { if (t.ws) t.ws.close(1000, 'session ditutup dari panel'); } catch (e) { /* abaikan */ }
  try { t.term.dispose(); } catch (e) { /* abaikan */ }
  t.host.remove();
  const i = webTerminals.indexOf(t);
  if (i >= 0) webTerminals.splice(i, 1);
  activeWebTerminalId = webTerminals.length ? webTerminals[webTerminals.length - 1].localId : null;
  activateWebTerminal(activeWebTerminalId);
}

// tema terang/gelap
function themeName() {
  const m = window.vpsTheme ? window.vpsTheme.get() : 'auto';
  return m === 'light' ? 'Terang' : (m === 'dark' ? 'Gelap' : 'Otomatis');
}
function themeIcon() {
  const m = window.vpsTheme ? window.vpsTheme.get() : 'auto';
  return m === 'light' ? 'light_mode' : (m === 'dark' ? 'dark_mode' : 'brightness_auto');
}
function themeSheet() {
  if (!window.vpsTheme) return;
  const cur = window.vpsTheme.get();
  const pick = m => () => window.vpsTheme.set(m);
  sheet('Tampilan', [
    { label: 'Otomatis', sub: 'ikut pengaturan HP', icon: 'brightness_auto', tick: cur === 'auto', fn: pick('auto') },
    { label: 'Terang', icon: 'light_mode', tick: cur === 'light', fn: pick('light') },
    { label: 'Gelap', icon: 'dark_mode', tick: cur === 'dark', fn: pick('dark') }
  ]);
}

// package manager (apt)
const PK = { data: null, q: '', filter: 'all', results: null, searching: false, seq: 0, timer: null, shown: 150 };
let pkgJob = null;

async function loadPackages() {
  const d = await run(() => api('GET', '/pkg/overview'));
  if (!d) return;
  PK.data = d;
  // lanjut pantau kalau ada job yang masih jalan (misal habis refresh halaman)
  if (d.job && d.job.status === 'running' && (!pkgJob || pkgJob.id !== d.job.id)) pkgStartWatch(d.job);
  renderPackages();
}

function pkgSec(text) { return h('div', 'pkg-sec', text); }

function pkgRow(p, installed) {
  const row = h('div', 'pkg-row' + (installed ? ' tap' : ''));
  const main = h('div', 'pkg-main');
  const top = h('div', 'pkg-top');
  top.append(h('span', 'pkg-name', p.name));
  if (installed && p.version) top.append(h('span', 'pkg-ver', p.version));
  main.append(top, h('div', 'pkg-desc', p.desc || ''));
  if (installed) main.append(h('div', 'pkg-meta', fmtSize(p.size || 0) + (p.manual ? ' · dipasang manual' : ' · dependensi')));
  row.append(main);
  if (installed) {
    row.onclick = () => pkgInfoSheet(p);
  } else {
    const b = h('button', 'pkg-get' + (PK.data && PK.data.full ? '' : ' off'), 'Pasang');
    b.type = 'button';
    b.onclick = () => pkgInstall(p);
    row.append(b);
  }
  return row;
}

function renderPackages() {
  const list = $('#pkgList');
  const d = PK.data;
  list.textContent = '';
  if (!d) {
    list.append(h('div', 'proc-empty', 'Memuat daftar package…'));
    return;
  }
  $('#pkgNote').classList.toggle('hidden', !!d.full);
  const j = pkgJob;
  if (j && (j.status === 'running' || j.status === 'failed')) {
    const what = j.kind === 'update' ? 'perbarui daftar package' : 'pasang ' + j.name;
    const b = h('button', 'pkg-running', (j.status === 'running' ? 'Sedang ' + what : 'Gagal ' + what) + ' · lihat log');
    b.type = 'button';
    b.onclick = pkgLogSheet;
    list.append(b);
  }
  const q = PK.q.trim().toLowerCase();
  let inst = d.packages;
  if (PK.filter === 'manual') inst = inst.filter(p => p.manual);
  if (q) inst = inst.filter(p => p.name.toLowerCase().includes(q) || (p.desc || '').toLowerCase().includes(q));
  list.append(pkgSec('Sudah terpasang (' + inst.length + ')'));
  if (!inst.length) list.append(h('div', 'proc-empty', 'Tidak ada package terpasang yang cocok'));
  inst.slice(0, PK.shown).forEach(p => list.append(pkgRow(p, true)));
  if (inst.length > PK.shown) {
    const m = h('button', 'morerow', 'Tampilkan lebih banyak (' + (inst.length - PK.shown) + ')');
    m.type = 'button';
    m.onclick = () => { PK.shown += 150; renderPackages(); };
    list.append(m);
  }
  if (q) {
    const res = PK.results || [];
    list.append(pkgSec('Belum terpasang · hasil cari' + (PK.results ? ' (' + res.length + ')' : '')));
    if (PK.searching) list.append(h('div', 'proc-empty', 'Mencari…'));
    else if (q.length < 2) list.append(h('div', 'proc-empty', 'Ketik minimal 2 huruf buat cari package lain'));
    else if (!res.length) list.append(h('div', 'proc-empty', 'Tidak ada package lain yang cocok'));
    res.forEach(p => list.append(pkgRow(p, false)));
  } else {
    const rec = d.recommended || [];
    list.append(pkgSec('Belum terpasang · rekomendasi (' + rec.length + ')'));
    if (!rec.length) list.append(h('div', 'proc-empty', 'Semua rekomendasi sudah terpasang'));
    rec.forEach(p => list.append(pkgRow(p, false)));
  }
}

function pkgInfoSheet(p) {
  sheet(p.name, [
    { kv: ['Versi', p.version || '-'] },
    { kv: ['Ukuran', fmtSize(p.size || 0)] },
    { kv: ['Dipasang', p.manual ? 'Manual' : 'Otomatis (dependensi)'] },
    { kv: ['Deskripsi', p.desc || '-'] }
  ]);
}

function pkgSearchInput() {
  PK.q = $('#pkgSearch').value;
  clearTimeout(PK.timer);
  PK.results = null;
  const q = PK.q.trim().toLowerCase();
  const my = ++PK.seq;
  if (q.length < 2) {
    PK.searching = false;
    renderPackages();
    return;
  }
  PK.searching = true;
  renderPackages();
  PK.timer = setTimeout(async () => {
    let r = [];
    // karakter aneh nggak dikirim ke server, hasilnya kosong aja
    if (/^[a-z0-9][a-z0-9+._ \-]*$/.test(q)) {
      try {
        const d = await api('GET', '/pkg/search?q=' + enc(q));
        r = d.results || [];
      } catch (e) {
        if (e && e.name !== 'AbortError') toast((e && e.message) || 'Gagal mencari', 'err');
      }
    }
    if (my !== PK.seq) return;
    PK.results = r;
    PK.searching = false;
    renderPackages();
  }, 350);
}

async function pkgInstall(p) {
  if (!PK.data || !PK.data.full) {
    toast('Pasang package dimatikan di mode /root, butuh --scope=full', 'err');
    return;
  }
  const ok = await confirmD('Pasang "' + p.name + '"?', 'Dipasang ke VPS lewat apt-get sebagai root.', 'Pasang');
  if (!ok) return;
  const r = await run(() => api('POST', '/pkg/install', { name: p.name }));
  if (!r) return;
  pkgStartWatch(r.job);
  pkgLogSheet();
}

async function pkgUpdate() {
  if (!PK.data || !PK.data.full) {
    toast('Perbarui daftar dimatikan di mode /root, butuh --scope=full', 'err');
    return;
  }
  const r = await run(() => api('POST', '/pkg/update'));
  if (!r) return;
  pkgStartWatch(r.job);
  pkgLogSheet();
}

function pkgStartWatch(job) {
  if (pkgJob && pkgJob.tick) clearInterval(pkgJob.tick);
  const j = { id: job.id, kind: job.kind, name: job.name, status: 'running', code: null, log: '', next: 0, busy: false, tick: null, view: null };
  pkgJob = j;
  j.tick = setInterval(() => pkgPollJob(j), 1000);
  pkgPollJob(j);
  if (S.view === 'packages') renderPackages();
}

async function pkgPollJob(j) {
  if (j.busy) return;
  j.busy = true;
  try {
    const d = await api('GET', '/pkg/job/' + j.id + '?from=' + j.next, undefined, { quiet: true });
    j.log += d.log;
    j.next = d.next;
    j.status = d.status;
    j.code = d.code;
    if (j.view) j.view();
    if (d.status !== 'running') {
      clearInterval(j.tick);
      j.tick = null;
      const what = j.kind === 'update' ? 'Daftar package' : '"' + j.name + '"';
      if (d.status === 'done') toast(j.kind === 'update' ? 'Daftar package diperbarui' : what + ' terpasang');
      else toast('Gagal: ' + (j.kind === 'update' ? 'perbarui daftar' : 'pasang ' + j.name), 'err');
      if (S.view === 'packages') loadPackages();
    }
  } catch (e) {
    // job hilang (server restart), berhenti pantau
    if (e && e.status === 404) {
      clearInterval(j.tick);
      j.tick = null;
      j.status = 'failed';
      j.log += '\n[job tidak ditemukan, mungkin panel sempat restart]\n';
      if (j.view) j.view();
      if (S.view === 'packages') renderPackages();
    }
  } finally {
    j.busy = false;
  }
}

function pkgLogSheet() {
  const j = pkgJob;
  if (!j) return;
  const st = h('div', 'pkg-logstat');
  const pre = h('pre', 'pkg-log');
  const box = h('div');
  box.append(st, pre);
  const draw = first => {
    // sheet sudah ditutup, lepas dari job
    if (!first && !pre.isConnected) { if (j.view === draw) j.view = null; return; }
    const stick = first || pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
    pre.textContent = j.log || 'Menunggu output…';
    if (stick) pre.scrollTop = pre.scrollHeight;
    const name = j.kind === 'update' ? 'Perbarui daftar package' : 'Pasang ' + j.name;
    st.className = 'pkg-logstat' + (j.status === 'done' ? ' ok' : (j.status === 'failed' ? ' bad' : ''));
    st.textContent = j.status === 'running' ? name + ' · berjalan…' : (j.status === 'done' ? name + ' · selesai' : name + ' · gagal' + (j.code != null ? ' (kode ' + j.code + ')' : ''));
  };
  j.view = draw;
  sheet(null, [{ node: box }]);
  draw(true);
}

function initPackages() {
  $('#pkgSearch').addEventListener('input', pkgSearchInput);
  $('#pkgRefresh').onclick = () => loadPackages();
  $('#pkgUpdate').onclick = pkgUpdate;
  document.querySelectorAll('[data-pkgfilter]').forEach(b => {
    b.onclick = () => {
      PK.filter = b.dataset.pkgfilter;
      PK.shown = 150;
      document.querySelectorAll('[data-pkgfilter]').forEach(x => x.classList.toggle('active', x === b));
      renderPackages();
    };
  });
}

function setView(view) {
  if (S.selecting) { S.selecting = false; S.sel.clear(); }
  S.view = view;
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
    CP.pollTimer = setInterval(copilotPoll, 350);
  }
}

const CP = {
  chats: [], active: LS.get('vpsacc_copilot_active', null), after: 0, replayUntil: 0, pollTimer: null, polling: false, loaded: false,
  assistantNode: null, assistantText: '', activities: new Map(), busy: false, authenticated: false,
  settings: null,
  loginJobId: null, loginAfter: 0, loginOutput: '', loginPollTimer: null, loginPolling: false, loginStarting: false
};

function setActiveCopilotChat(id) {
  CP.active = id || null;
  if (CP.active) LS.set('vpsacc_copilot_active', CP.active);
  else LS.del('vpsacc_copilot_active');
}

function copilotScroll() {
  const box = $('#copilotMessages');
  box.scrollTop = box.scrollHeight;
}
function enhanceCopilotCodeBlocks(body) {
  body.querySelectorAll('pre').forEach(pre => {
    const code = pre.querySelector('code');
    if (!code) return;

    const source = code.textContent || '';
    const lineCount = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
    const wrapper = h('div', 'copilot-code-block');
    const toolbar = h('div', 'copilot-code-toolbar');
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
function renderCopilotMarkdown(body, text) {
  try {
    if (window.marked && typeof window.marked.parse === 'function' && window.DOMPurify) {
      const html = window.marked.parse(text, { gfm: true });
      body.innerHTML = window.DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
      enhanceCopilotCodeBlocks(body);
      return;
    }
  } catch (e) {}
  body.textContent = text || '';
}
function copilotMessage(role, text) {
  const row = h('div', 'copilot-message ' + role);
  row.append(h('div', 'copilot-role', role === 'user' ? 'Kamu' : 'Copilot'));
  const body = h('div', 'copilot-message-body' + (role === 'assistant' ? '' : ' plain'));
  if (role === 'assistant') renderCopilotMarkdown(body, text || '');
  else body.textContent = text || '';
  row.append(body);
  $('#copilotMessages').append(row);
  copilotScroll();
  return body;
}
function copilotActivity(id, label) {
  let node = id && CP.activities.get(id);
  if (node) {
    if (label) $('.copilot-activity-title', node).textContent = label;
    return node;
  }
  node = h('div', 'copilot-activity');
  node.append(h('div', 'copilot-activity-title', label || 'Aktivitas Copilot'));
  const details = h('pre', 'copilot-activity-details');
  node.append(details);
  $('#copilotMessages').append(node);
  if (id) CP.activities.set(id, node);
  copilotScroll();
  return node;
}
function copilotActivityText(node) {
  return $('.copilot-activity-details', node);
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
    $('#copilotMessages').append(node);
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
  if (label) $('.copilot-command-state', node).textContent = label;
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
  CP.activities.clear();
  CP.assistantNode = null;
  CP.assistantText = '';
  const history = [
    ...(chat.messages || []).map(message => ({ kind: 'message', at: message.at || 0, message })),
    ...(chat.activities || []).map(activity => ({ kind: 'activity', at: activity.startedAt || activity.endedAt || 0, activity }))
  ].sort((a, b) => a.at - b.at);
  history.forEach(item => {
    if (item.kind === 'message') {
      copilotMessage(item.message.role, item.message.content);
      return;
    }
    const a = item.activity;
    if (a.kind === 'command') {
      const label = a.running ? 'Berjalan' : (a.error ? 'Gagal' : (a.signal ? 'Dihentikan' : (a.code === 0 ? 'Selesai' : 'Kode ' + a.code)));
      const node = copilotCommandActivity(a.id, label, a.command, a.cwd);
      if (a.error || (a.code != null && a.code !== 0)) node.classList.add('failed');
      appendCopilotCommandOutput(node, a.output || '');
      if (a.error) appendCopilotCommandOutput(node, '\n' + a.error);
    } else {
      const node = copilotActivity(null, 'Tool • ' + (a.name || 'aktivitas'));
      const details = copilotActivityText(node);
      if (a.output) details.textContent += a.output;
      if (a.error) details.textContent += '\n' + a.error;
    }
  });
  if (!(chat.messages || []).length && !(chat.activities || []).length) {
    box.append(h('div', 'copilot-empty', 'Tanyakan sesuatu atau minta Copilot mengelola file dalam scope panel.'));
  }
}
function renderCopilotChats() {
  const list = $('#copilotChatList');
  list.replaceChildren();
  if (!CP.chats.length) {
    list.append(h('div', 'copilot-empty small', 'Belum ada chat.'));
    return;
  }
  CP.chats.forEach(chat => {
    const item = h('button', 'copilot-chat-item' + (chat.id === CP.active ? ' active' : ''));
    item.type = 'button';
    item.append(h('strong', null, chat.title || 'Chat baru'));
    if (chat.directory) item.append(h('small', null, chat.directory));
    item.append(h('small', null, fmtDate(chat.updatedAt) + (chat.running ? ' • berjalan' : '')));
    item.onclick = () => loadCopilotChat(chat.id);
    list.append(item);
  });
}
function updateCopilotControls() {
  const chat = CP.chats.find(x => x.id === CP.active);
  $('#copilotTitle').textContent = chat ? chat.title || 'Chat baru' : 'Pilih atau buat chat';
  $('#copilotDelete').disabled = !chat || CP.busy || chat.running;
  $('#copilotInput').disabled = !chat || !CP.authenticated || CP.busy || !!(chat && chat.running);
  $('#copilotSend').disabled = $('#copilotInput').disabled;
  $('#copilotPlus').disabled = !CP.authenticated || CP.loading || CP.busy || !!(chat && chat.running);
  $('#copilotNew').disabled = !CP.authenticated || CP.busy || !!CP.loading;
  $('#copilotLogin').disabled = !!CP.loading || CP.loginStarting || !!CP.loginJobId;
  $('#copilotLogin').classList.toggle('hidden', CP.authenticated);
  $('#copilotScope').textContent = CP.scope ? 'Scope ' + CP.scope : '';
  $('#copilotScope').classList.toggle('full', CP.scope === '/');
}
async function openCopilotSettings() {
  try {
    const result = await api('GET', '/copilot/settings');
    const settings = result.settings;
    const form = h('div', 'copilot-settings-form');
    const hint = h('div', 'copilot-settings-hint',
      'Preferensi berlaku untuk semua chat Copilot. Batas scope dan konfirmasi command tetap mengikuti pengaturan panel.');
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
    form.append(hint, language.field, verbosity.field, customLabel, save);
    sheet('Pengaturan Copilot', [{ node: form }]);
    save.onclick = async () => {
      save.disabled = true;
      try {
        const updated = await api('PUT', '/copilot/settings', {
          language: language.select.value,
          verbosity: verbosity.select.value,
          instructions: instructions.value
        });
        CP.settings = updated.settings;
        closeOv();
        toast('Pengaturan Copilot disimpan');
      } catch (e) {
        toast(e.message || 'Pengaturan Copilot gagal disimpan', 'err');
      } finally {
        save.disabled = false;
      }
    };
  } catch (e) {
    toast(e.message || 'Pengaturan Copilot gagal dibuka', 'err');
  }
}
async function loadCopilotChat(id) {
  try {
    const chat = await api('GET', '/copilot/chats/' + encodeURIComponent(id));
    setActiveCopilotChat(chat.id);
    CP.after = chat.running ? Math.max(0, chat.turnStartSeq - 1) : chat.eventSeq;
    CP.replayUntil = chat.running ? chat.eventSeq : 0;
    renderCopilotHistory(chat);
    renderCopilotChats();
    updateCopilotControls();
    if (chat.running) await copilotPoll();
    if (window.innerWidth <= 680) $('#copilotSidebar').classList.add('closed');
  } catch (e) {
    toast(e.message || 'Chat Copilot gagal dibuka', 'err');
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
    const data = await api('GET', '/copilot/chats');
    CP.chats = data.chats || [];
    CP.loaded = true;
    if (CP.active && !CP.chats.some(c => c.id === CP.active)) setActiveCopilotChat(null);
    if (!CP.active && CP.chats.length) setActiveCopilotChat(CP.chats[0].id);
    renderCopilotChats();
    updateCopilotControls();
    if (CP.active) await loadCopilotChat(CP.active);
    else renderCopilotHistory({ messages: [], activities: [] });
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
  if (CP.polling || S.view !== 'copilot' || !CP.active) return;
  CP.polling = true;
  const id = CP.active;
  try {
    const result = await api('GET', '/copilot/chats/' + encodeURIComponent(id) + '/events?after=' + CP.after);
    if (id !== CP.active) return;
    (result.events || []).forEach(event => handleCopilotEvent(event));
    CP.after = result.next;
    const chat = CP.chats.find(c => c.id === id);
    if (chat) chat.running = !!result.running;
    updateCopilotControls();
    if (!result.running && (result.events || []).some(e => e.type === 'turn_end')) {
      const data = await api('GET', '/copilot/chats');
      CP.chats = data.chats || [];
      renderCopilotChats();
      updateCopilotControls();
    }
  } catch (e) {
    if (e.status !== 404) $('#copilotAuthText').textContent = e.message || 'Koneksi Copilot terputus.';
  } finally {
    CP.polling = false;
  }
}
function handleCopilotEvent(event) {
  const data = event.data || {};
  if (event.type === 'assistant_delta') {
    if (!CP.assistantNode) CP.assistantNode = copilotMessage('assistant', '');
    CP.assistantText += data.text || '';
    renderCopilotMarkdown(CP.assistantNode, CP.assistantText);
    copilotScroll();
  } else if (event.type === 'assistant_final') {
    if (!CP.assistantNode) CP.assistantNode = copilotMessage('assistant', '');
    CP.assistantText = data.content || CP.assistantText;
    renderCopilotMarkdown(CP.assistantNode, CP.assistantText);
    CP.assistantNode = null;
    CP.assistantText = '';
  } else if (event.type === 'tool_start') {
    if (data.name === 'run_command' || data.name === 'run_safe_command') {
      const args = data.args || {};
      copilotCommandActivity(data.id, 'Menyiapkan command', args.command || args.action || data.name, args.cwd);
    } else {
      const node = copilotActivity(data.id, 'Tool • ' + data.name);
      copilotActivityText(node).textContent = JSON.stringify(data.args || {}, null, 2);
    }
  } else if (event.type === 'tool_complete') {
    const node = CP.activities.get(data.id) || copilotActivity(data.id);
    if (node.classList.contains('copilot-command-drawer')) {
      if (!data.success) node.classList.add('failed');
      if (data.error) appendCopilotCommandOutput(node, '\n' + data.error);
    } else {
      node.classList.toggle('failed', !data.success);
      const details = copilotActivityText(node);
      if (data.error) details.textContent += '\n' + data.error;
    }
  } else if (event.type === 'open_file') {
    const node = copilotActivity(data.id, 'File siap dibuka di editor');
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
    const existing = CP.activities.get(data.id);
    const isMcp = event.type === 'mcp_approval_required';
    const isCommand = !!(existing && existing.classList.contains('copilot-command-drawer'));
    const node = isCommand
      ? copilotCommandActivity(data.id, 'Menunggu persetujuan', data.command || '', data.cwd || '')
      : copilotActivity(data.id, isMcp ? 'Menunggu persetujuan MCP tool' : 'Menunggu persetujuan command');
    if (isMcp) {
      node.dataset.mcpApproval = '1';
      $('.copilot-activity-title', node).textContent = 'Menunggu persetujuan MCP tool';
    }
    if (isCommand) node.open = true;
    else copilotActivityText(node).textContent = isMcp
      ? data.serverName + ' / ' + (data.title || data.toolName) + '\n' + JSON.stringify(data.args || {}, null, 2)
      : '$ ' + data.command + '\nDi: ' + data.cwd;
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
    const node = CP.activities.get(data.id);
    const actions = node && $('.copilot-approval-actions', node);
    if (node && node.classList.contains('copilot-command-drawer')) {
      $('.copilot-command-state', node).textContent = data.approved ? 'Disetujui' : 'Ditolak';
    } else if (node) {
      const isMcp = node.dataset.mcpApproval === '1';
      $('.copilot-activity-title', node).textContent = data.approved
        ? (isMcp ? 'MCP tool disetujui' : 'Command disetujui')
        : (isMcp ? 'MCP tool ditolak' : 'Command ditolak');
    }
    if (actions) actions.replaceChildren(h('span', 'copilot-note', (data.approved ? 'Disetujui' : 'Ditolak') + (data.reason ? ' • ' + data.reason : '')));
  } else if (event.type === 'error' || event.type === 'storage_error') {
    copilotMessage('system', data.message || 'Terjadi kesalahan Copilot.');
  } else if (event.type === 'turn_end') {
    CP.assistantNode = null;
    CP.assistantText = '';
  }
}
async function newCopilotChat() {
  try {
    const chat = await api('POST', '/copilot/chats', {});
    setActiveCopilotChat(chat.id);
    await loadCopilot();
    if (window.innerWidth <= 680) $('#copilotSidebar').classList.add('closed');
  } catch (e) {
    toast(e.message || 'Chat baru gagal dibuat', 'err');
  }
}
async function sendCopilotMessage(event) {
  event.preventDefault();
  const input = $('#copilotInput');
  const message = input.value.trim();
  if (!message || !CP.active || CP.busy) return;
  CP.busy = true;
  updateCopilotControls();
  try {
    await api('POST', '/copilot/chats/' + encodeURIComponent(CP.active) + '/messages', { message });
    input.value = '';
    await loadCopilotChat(CP.active);
    const chat = CP.chats.find(c => c.id === CP.active);
    if (chat) chat.running = true;
    updateCopilotControls();
  } catch (e) {
    toast(e.message || 'Pesan gagal dikirim', 'err');
  } finally {
    CP.busy = false;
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

function processDetail(p) {
  const ram = fmtSize(p.rss);
  sheet('Proses · PID ' + p.pid, [
    { kv: ['Nama', p.name] }, { kv: ['Pemilik', p.user + ' (UID ' + p.uid + ')'] },
    { kv: ['Status', p.state] }, { kv: ['Parent PID', String(p.ppid)] },
    { kv: ['CPU', p.cpu.toFixed(1) + '%'] }, { kv: ['RAM (RSS)', ram + ' (' + (Number(p.rssPct) || 0).toFixed(2) + '%)'] },
    { kv: ['Asal', p.source === 'terminal' ? 'Web Terminal' : 'Global VPS'] },
    { kv: ['Executable', p.executable || 'tidak tersedia'] },
    { kv: ['Command', p.command || p.name] },
    ...(p.protected ? [{ kv: ['Aksi', 'proses panel / sistem inti dilindungi'] }] : [
      { label: 'Hentikan · SIGTERM', icon: 'stop_circle', red: true, fn: () => signalProcess(p, 'TERM') },
      { label: 'Paksa hentikan · SIGKILL', icon: 'delete_forever', red: true, fn: () => signalProcess(p, 'KILL') }
    ])
  ]);
}
async function signalProcess(p, signal) {
  const label = signal === 'KILL' ? 'SIGKILL' : 'SIGTERM';
  const yes = await confirmD(label + ' PID ' + p.pid + '?', 'Command: ' + (p.command || p.name) + '\nAksi ini dapat menghentikan service atau aplikasi yang sedang digunakan.', 'Hentikan', true);
  if (!yes) return;
  const result = await run(() => api('POST', '/processes/' + p.pid + '/signal', { signal, startTime: p.startTime }));
  if (result) { toast(label + ' dikirim ke PID ' + p.pid); setTimeout(refreshProcesses, 800); }
}

async function refreshProcesses() {
  if (processLoading || S.view !== 'processes') return;
  processLoading = true;
  try {
    processSnapshot = await api('GET', '/processes');
    processData = processSnapshot.processes || [];
    renderProcesses();
    $('#procUpdated').textContent = 'diperbarui ' + new Date(processSnapshot.sampledAt).toLocaleTimeString('id-ID') + ' · refresh 2,5 detik';
  } catch (e) {
    if (e.status !== 401) $('#procUpdated').textContent = 'gagal memuat: ' + e.message;
  } finally { processLoading = false; }
}
function renderProcesses() {
  if (processSnapshot) {
    $('#procCpu').textContent = processSnapshot.cpu.toFixed(1) + '%';
    $('#procRam').textContent = fmtSize(processSnapshot.mem.used) + ' / ' + fmtSize(processSnapshot.mem.total);
    $('#procCount').textContent = String(processSnapshot.count);
  }
  const q = $('#procSearch').value.trim().toLowerCase();
  const sort = $('#procSort').value;
  let rows = processData.filter(p => processFilter === 'all' || p.source === processFilter);
  if (q) rows = rows.filter(p => String(p.pid).includes(q) || p.name.toLowerCase().includes(q) || p.command.toLowerCase().includes(q) || p.user.toLowerCase().includes(q));
  rows.sort((a, b) => sort === 'ram' ? b.rss - a.rss : sort === 'pid' ? a.pid - b.pid : sort === 'name' ? a.name.localeCompare(b.name) : b.cpu - a.cpu);
  const list = $('#procList');
  list.textContent = '';
  if (!rows.length) { list.append(h('div', 'proc-empty', 'Tidak ada proses yang cocok')); return; }
  const frag = document.createDocumentFragment();
  rows.forEach(p => {
    const row = h('button', 'proc-row');
    row.type = 'button';
    row.dataset.processPid = String(p.pid);
    const top = h('div', 'proc-rowtop');
    const name = h('strong', 'proc-name', p.name);
    const pid = h('span', 'proc-pid', 'PID ' + p.pid);
    const source = h('span', 'proc-origin ' + (p.source === 'terminal' ? 'terminal' : ''), p.source === 'terminal' ? 'Terminal web' : 'Global');
    top.append(name, pid, source);
    const cmd = h('div', 'proc-command', p.command || p.name);
    const meta = h('div', 'proc-meta');
    meta.append(h('span', null, p.user + ' · ' + p.state), h('span', null, 'CPU ' + p.cpu.toFixed(1) + '%'), h('span', null, 'RAM ' + fmtSize(p.rss) + ' · ' + (Number(p.rssPct) || 0).toFixed(1) + '%'));
    row.append(top, cmd, meta);
    frag.append(row);
  });
  list.append(frag);
}

function wire() {
  const list = $('#list');
  let lp = null;
  let lpFired = false;
  let sx = 0;
  let sy = 0;
  list.addEventListener('pointerdown', e => {
    const row = e.target.closest('.row');
    if (!row || e.target.closest('.rmore')) return;
    lpFired = false;
    sx = e.clientX;
    sy = e.clientY;
    clearTimeout(lp);
    lp = setTimeout(() => {
      lpFired = true;
      if (navigator.vibrate) navigator.vibrate(15);
      if (!S.selecting) { S.selecting = true; S.sel.clear(); render(); }
      S.sel.add(row.dataset.name);
      updateSel();
    }, 430);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => list.addEventListener(t, () => clearTimeout(lp)));
  list.addEventListener('pointermove', e => {
    if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) clearTimeout(lp);
  });
  list.addEventListener('contextmenu', e => e.preventDefault());
  list.addEventListener('click', e => {
    if (lpFired) { lpFired = false; return; }
    const mr = e.target.closest('.morerow');
    if (mr) { S.shown += 300; render(); return; }
    const row = e.target.closest('.row');
    if (!row) return;
    const it = getItem(row.dataset.name);
    if (!it) return;
    if (e.target.closest('.rmore')) { itemMenu(it); return; }
    if (S.selecting) {
      if (S.sel.has(it.name)) S.sel.delete(it.name); else S.sel.add(it.name);
      updateSel();
    } else openItem(it);
  });
  $('#scroll').addEventListener('scroll', e => $('#nav').classList.toggle('scrolled', e.target.scrollTop > 48), { passive: true });

  $('#btnUp').onclick = () => {
    if (S.selecting) {
      const all = visibleItems();
      if (S.sel.size === all.length) S.sel.clear(); else all.forEach(i => S.sel.add(i.name));
      updateSel();
    } else if (S.parent) go(S.parent);
  };
  $('#btnSel').onclick = () => { if (S.selecting) exitSelect(); else { S.selecting = true; render(); } };
  $('#tabHome').onclick = () => { setView('files'); if (S.path !== S.scope) go(S.scope); };
  $('#btnSearch').onclick = () => openSearch();
  $('#tabTerminal').onclick = () => setView('terminal');
  $('#tabProcesses').onclick = () => setView('processes');
  $('#tabPackages').onclick = () => setView('packages');
  $('#tabCopilot').onclick = () => setView('copilot');
  $('#copilotNew').onclick = newCopilotChat;
  $('#copilotLogin').onclick = startCopilotLogin;
  $('#copilotLoginCopy').onclick = () => copyText($('#copilotLoginCode').textContent)
    .then(() => toast('Kode verifikasi disalin'), () => toast('Gagal menyalin kode', 'err'));
  $('#copilotSettings').onclick = openCopilotSettings;
  $('#copilotDelete').onclick = deleteCopilotChat;
  $('#copilotComposer').addEventListener('submit', sendCopilotMessage);
  window.CopilotMcp.init({ api, toast, confirmD, openOv, closeOv });
  $('#copilotInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('#copilotComposer').requestSubmit();
    }
  });
  $('#copilotShowList').onclick = () => $('#copilotSidebar').classList.remove('closed');
  initPackages();
  $('#tabAdd').onclick = () => { setView('files'); addSheet(); };
  $('#btnMenu').onclick = menuSheet;
  $('#termNew').onclick = createWebTerminalSession;
  $('#termClose').onclick = closeActiveWebTerminal;
  $('#procRefresh').onclick = refreshProcesses;
  $('#procSearch').addEventListener('input', renderProcesses);
  $('#procSort').addEventListener('change', renderProcesses);
  $('#procList').addEventListener('click', e => { const row = e.target.closest('[data-process-pid]'); if (row) { const proc = processData.find(p => p.pid === Number(row.dataset.processPid)); if (proc) processDetail(proc); } });
  document.querySelectorAll('.proc-filter').forEach(b => b.onclick = () => { processFilter = b.dataset.filter; document.querySelectorAll('.proc-filter').forEach(x => x.classList.toggle('active', x === b)); renderProcesses(); });
  $('#termKeys').addEventListener('click', e => { const b = e.target.closest('[data-key]'); if (b) terminalKey(b.dataset.key); });
  $('#sbCopy').onclick = () => opClip('copy', [...S.sel]);
  $('#sbCut').onclick = () => opClip('move', [...S.sel]);
  $('#sbZip').onclick = () => opZip([...S.sel]);
  $('#sbDel').onclick = () => opDelete([...S.sel]);
  $('#sbMore').onclick = selMore;
  $('#pasteGo').onclick = opPaste;
  $('#pasteX').onclick = () => { S.clip = null; chrome(); };
  $('#fileInp').onchange = e => {
    const fs = [...e.target.files];
    if (fs.length) startUpload(fs);
  };

  $('#lgBtn').onclick = doLogin;
  $('#lgToken').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  $('#lgEye').onclick = () => {
    const i = $('#lgToken');
    const show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    $('#lgEye').firstChild.textContent = show ? 'visibility_off' : 'visibility';
  };
}

const isShell = it => it.type !== 'dir' && /\.(sh|bash)$/i.test(it.name);

function copyText(t) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
  return new Promise((ok, bad) => {
    const ta = h('textarea');
    ta.value = t;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.append(ta);
    ta.focus();
    ta.select();
    let r = false;
    try { r = document.execCommand('copy'); } catch (e) { /* gagal */ }
    ta.remove();
    if (r) ok(); else bad(new Error('gagal menyalin'));
  });
}

const PAL = ['#1c1c1e', '#ff453a', '#32d74b', '#ffd60a', '#0a84ff', '#bf5af2', '#64d2ff', '#e5e5ea',
  '#636366', '#ff6961', '#4cd964', '#ffe066', '#409cff', '#da8fff', '#70d7ff', '#ffffff'];
function c256(n) {
  if (isNaN(n) || n < 0 || n > 255) return null;
  if (n < 16) return PAL[n];
  if (n >= 232) { const g = 8 + 10 * (n - 232); return 'rgb(' + g + ',' + g + ',' + g + ')'; }
  n -= 16;
  const v = x => (x ? 55 + x * 40 : 0);
  return 'rgb(' + v(Math.floor(n / 36)) + ',' + v(Math.floor(n / 6) % 6) + ',' + v(n % 6) + ')';
}

// emulator terminal sederhana: warna ansi, \r, hapus baris, clear. bukan buat aplikasi layar penuh (top, nano)
function Term(box, out) {
  const MAXL = 2500;
  const lines = [{ ch: [], sk: [] }];
  const nodes = [];
  const dirty = new Set();
  const cssCache = new Map();
  let row = 0;
  let col = 0;
  let top = 0;
  let pend = '';
  let raf = 0;
  let stick = true;
  let st = { fg: null, bg: null, f: 0 };
  let skey = '';
  box.addEventListener('scroll', () => { stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60; }, { passive: true });
  const ensure = r => { while (lines.length <= r) lines.push({ ch: [], sk: [] }); return lines[r]; };
  const mark = r => { dirty.add(r); };

  function cssFor(k) {
    let c = cssCache.get(k);
    if (c !== undefined) return c;
    const p = k.split('|');
    let fg = p[0] || null;
    let bg = p[1] || null;
    const f = +p[2];
    if (f & 16) { const t = fg || '#e5e5ea'; fg = bg || '#0b0b0d'; bg = t; }
    c = '';
    if (fg) c += 'color:' + fg + ';';
    if (bg) c += 'background:' + bg + ';';
    if (f & 1) c += 'font-weight:700;';
    if (f & 2) c += 'opacity:.65;';
    if (f & 4) c += 'font-style:italic;';
    if (f & 8) c += 'text-decoration:underline;';
    cssCache.set(k, c);
    return c;
  }
  function put(chr) {
    const L = ensure(row);
    while (L.ch.length < col) { L.ch.push(' '); L.sk.push(''); }
    L.ch[col] = chr;
    L.sk[col] = skey;
    col++;
    mark(row);
  }
  function sgr(a) {
    if (!a.length) a = [0];
    for (let k = 0; k < a.length; k++) {
      const v = isNaN(a[k]) ? 0 : a[k];
      if (v === 0) st = { fg: null, bg: null, f: 0 };
      else if (v === 1) st.f |= 1;
      else if (v === 2) st.f |= 2;
      else if (v === 3) st.f |= 4;
      else if (v === 4) st.f |= 8;
      else if (v === 7) st.f |= 16;
      else if (v === 22) st.f &= ~3;
      else if (v === 23) st.f &= ~4;
      else if (v === 24) st.f &= ~8;
      else if (v === 27) st.f &= ~16;
      else if (v >= 30 && v <= 37) st.fg = PAL[v - 30];
      else if (v === 39) st.fg = null;
      else if (v >= 40 && v <= 47) st.bg = PAL[v - 40];
      else if (v === 49) st.bg = null;
      else if (v >= 90 && v <= 97) st.fg = PAL[v - 90 + 8];
      else if (v >= 100 && v <= 107) st.bg = PAL[v - 100 + 8];
      else if (v === 38 || v === 48) {
        const t = v === 38 ? 'fg' : 'bg';
        if (a[k + 1] === 5) { st[t] = c256(a[k + 2]); k += 2; }
        else if (a[k + 1] === 2) { st[t] = 'rgb(' + a[k + 2] + ',' + a[k + 3] + ',' + a[k + 4] + ')'; k += 4; }
      }
    }
    skey = (st.fg || st.bg || st.f) ? (st.fg || '') + '|' + (st.bg || '') + '|' + st.f : '';
  }
  function clearAll() {
    lines.length = 0;
    lines.push({ ch: [], sk: [] });
    nodes.length = 0;
    out.textContent = '';
    dirty.clear();
    row = 0;
    col = 0;
    top = 0;
  }
  function csi(p, f) {
    const a = p.replace(/^[?>!=]/, '').split(';').map(x => (x === '' ? NaN : +x));
    const n1 = isNaN(a[0]) ? 1 : a[0];
    const m0 = isNaN(a[0]) ? 0 : a[0];
    if (f === 'm') { sgr(p === '' ? [] : a); return; }
    if (/^[?>!=]/.test(p)) return;
    if (f === 'K') {
      const L = ensure(row);
      if (m0 === 0) { L.ch.length = Math.min(L.ch.length, col); L.sk.length = L.ch.length; }
      else if (m0 === 1) { for (let k = 0; k < col && k < L.ch.length; k++) { L.ch[k] = ' '; L.sk[k] = ''; } }
      else { L.ch.length = 0; L.sk.length = 0; }
      mark(row);
    } else if (f === 'J') {
      if (m0 === 2 || m0 === 3) clearAll();
      else if (m0 === 0) {
        const L = ensure(row);
        L.ch.length = Math.min(L.ch.length, col);
        L.sk.length = L.ch.length;
        mark(row);
        lines.length = row + 1;
        while (nodes.length > lines.length) nodes.pop().remove();
      }
    } else if (f === 'H' || f === 'f') {
      row = top + (isNaN(a[0]) ? 1 : a[0]) - 1;
      col = (isNaN(a[1]) ? 1 : a[1]) - 1;
      ensure(row);
    } else if (f === 'A') row = Math.max(0, row - n1);
    else if (f === 'B') { row += n1; ensure(row); }
    else if (f === 'C') col += n1;
    else if (f === 'D') col = Math.max(0, col - n1);
    else if (f === 'G') col = Math.max(0, n1 - 1);
    else if (f === 'd') { row = top + n1 - 1; ensure(row); }
  }
  function render() {
    raf = 0;
    while (nodes.length < lines.length) {
      const d = document.createElement('div');
      d.className = 'tl';
      out.append(d);
      nodes.push(d);
      dirty.add(nodes.length - 1);
    }
    for (const i of dirty) {
      const L = lines[i];
      const d = nodes[i];
      if (!L || !d) continue;
      d.textContent = '';
      let k = 0;
      while (k < L.ch.length) {
        let e = k + 1;
        while (e < L.ch.length && L.sk[e] === L.sk[k]) e++;
        const t = L.ch.slice(k, e).join('');
        if (L.sk[k]) {
          const sp = document.createElement('span');
          sp.style.cssText = cssFor(L.sk[k]);
          sp.textContent = t;
          d.append(sp);
        } else d.append(document.createTextNode(t));
        k = e;
      }
    }
    dirty.clear();
    if (lines.length > MAXL + 300) {
      const cut = lines.length - MAXL;
      lines.splice(0, cut);
      for (let i = 0; i < cut; i++) nodes.shift().remove();
      row = Math.max(0, row - cut);
      top = Math.max(0, top - cut);
    }
    if (stick) box.scrollTop = box.scrollHeight;
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(render); };

  this.write = text => {
    const s = pend + text;
    pend = '';
    const n = s.length;
    let i = 0;
    while (i < n) {
      const c = s[i];
      if (c === '\x1b') {
        if (i + 1 >= n) { pend = s.slice(i); break; }
        const d = s[i + 1];
        if (d === '[') {
          let j = i + 2;
          while (j < n && !(s.charCodeAt(j) >= 0x40 && s.charCodeAt(j) <= 0x7e)) j++;
          if (j >= n) { pend = s.slice(i); break; }
          csi(s.slice(i + 2, j), s[j]);
          i = j + 1;
          continue;
        }
        if (d === ']') {
          let j = i + 2;
          while (j < n && s[j] !== '\x07' && !(s[j] === '\x1b' && s[j + 1] === '\\')) j++;
          if (j >= n) { pend = s.slice(i); break; }
          i = s[j] === '\x07' ? j + 1 : j + 2;
          continue;
        }
        i += (d === '(' || d === ')') ? 3 : 2;
        continue;
      }
      if (c === '\r') col = 0;
      else if (c === '\n') { row++; col = 0; ensure(row); }
      else if (c === '\b') { if (col > 0) col--; }
      else if (c === '\t') col = (col + 8) & ~7;
      else if (c >= ' ') put(c);
      i++;
    }
    if (pend.length > 300) pend = '';
    schedule();
  };
  this.clear = () => { clearAll(); pend = ''; st = { fg: null, bg: null, f: 0 }; skey = ''; schedule(); };
  this.text = () => lines.map(L => L.ch.join('')).join('\n').replace(/\n+$/, '');
}

const termCols = () => Math.max(40, Math.min(200, Math.floor((window.innerWidth - 26) / 7.3)));

async function opRunScript(name) {
  // jalankan di web terminal asli (PTY) biar TUI seperti nano bisa diketik langsung
  const fp = full(name);
  setView('terminal');
  const cmd = 'clear; bash ' + JSON.stringify(fp) + '\n';
  const existing = activeWebTerminal();
  if (existing && existing.ready && existing.ws && existing.ws.readyState === WebSocket.OPEN) {
    try {
      existing.ws.send(JSON.stringify({ type: 'input', data: cmd }));
      existing.term.focus();
      return;
    } catch (e) { /* buat session baru */ }
  }
  await createWebTerminalSession(cmd);
}

function openTerminal(job) {
  const pg = h('div', 'page dark');
  const head = h('div', 'page-head');
  const row = h('div', 'page-row');
  const bClose = ib('close');
  const title = h('div', 'page-title');
  const ts = h('small', null, 'Memulai…');
  title.append(h('b', null, job.name), ts);
  const bCopy = ib('content_copy');
  const bStop = h('button', 'tbtn red', 'Stop');
  bStop.type = 'button';
  row.append(bClose, title, bCopy, bStop);
  head.append(row);
  const box = h('div', 'termbox');
  const out = h('div');
  box.append(out);
  const bar = h('div', 'tbar');
  const keys = h('div', 'tkeys');
  const inRow = h('div', 'tin');
  const inp = h('input');
  inp.placeholder = 'Ketik masukan lalu Kirim';
  inp.autocapitalize = 'off';
  inp.autocomplete = 'off';
  inp.spellcheck = false;
  inp.setAttribute('autocorrect', 'off');
  const bSend = h('button', null, 'Kirim');
  bSend.type = 'button';
  inRow.append(inp, bSend);
  bar.append(keys, inRow);
  pg.append(head, box, bar);

  const term = new Term(box, out);
  let id = job.id;
  let from = 0;
  let gen = 0;
  let stopped = false;
  let running = true;
  let stopping = false;
  let ctl = null;

  const setStatus = d => {
    running = d.running;
    if (d.running) ts.textContent = stopping ? 'Menghentikan…' : 'Berjalan…';
    else ts.textContent = d.killed ? 'Dihentikan' : (d.code === 0 ? 'Selesai • kode 0' : 'Gagal • kode ' + d.code);
    bStop.textContent = running ? (stopping ? 'Paksa' : 'Stop') : 'Ulangi';
    bStop.className = 'tbtn' + (running ? ' red' : '');
    bar.classList.toggle('hidden', !running);
  };
  async function loop() {
    const g = ++gen;
    while (!stopped && g === gen) {
      ctl = new AbortController();
      let d;
      try {
        d = await api('GET', '/run/' + id + '?from=' + from + '&wait=20', undefined, { signal: ctl.signal });
      } catch (e) {
        if (e.name === 'AbortError' || stopped || g !== gen) return;
        if (e.status === 404) { ts.textContent = 'Proses sudah dihapus dari server'; running = false; bar.classList.add('hidden'); return; }
        ts.textContent = 'Koneksi putus, mencoba lagi…';
        await new Promise(r => setTimeout(r, 1500));
        continue;
      }
      if (g !== gen) return;
      if (d.truncated) term.write('\r\n[... output awal terpotong ...]\r\n');
      if (d.data) term.write(d.data);
      from = d.next;
      setStatus(d);
      if (!d.running) return;
    }
  }
  async function restart() {
    const j = await run(() => api('POST', '/run', { path: job.path, cols: termCols() }));
    if (!j) return;
    id = j.id;
    from = 0;
    stopping = false;
    term.clear();
    setStatus({ running: true });
    loop();
  }
  async function send(data) {
    if (!running) return;
    try { await api('POST', '/run/' + id + '/input', { data }); } catch (e) { toast(e.message, 'err'); }
  }
  const submit = () => { const v = inp.value; inp.value = ''; send(v + '\n'); inp.focus(); };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  bSend.onclick = submit;
  [['Ctrl+C', '\x03'], ['Ctrl+D', '\x04'], ['Tab', '\t'], ['Enter', '\n'], ['y', 'y\n'], ['n', 'n\n']].forEach(([lab, data]) => {
    const b = h('button', 'tkey', lab);
    b.type = 'button';
    b.addEventListener('mousedown', e => e.preventDefault());
    b.onclick = () => send(data);
    keys.append(b);
  });
  bStop.onclick = async () => {
    if (!running) { restart(); return; }
    const r = await run(() => api('POST', '/run/' + id + '/kill', { force: stopping }));
    if (r) { stopping = true; ts.textContent = 'Menghentikan…'; bStop.textContent = 'Paksa'; }
  };
  bCopy.onclick = () => copyText(term.text()).then(() => toast('Output disalin'), () => toast('Gagal menyalin', 'err'));
  bClose.onclick = () => closeOv();

  const vv = window.visualViewport;
  const fit = () => { pg.style.height = vv.height + 'px'; pg.style.top = vv.offsetTop + 'px'; };
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }
  openOv(pg, {
    onhide: () => {
      stopped = true;
      if (ctl) ctl.abort();
      if (vv) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); }
      if (running) toast('Skrip tetap jalan di server (Menu, Proses skrip)');
    }
  });
  loop();
}

async function jobsSheet() {
  const d = await run(() => api('GET', '/run'));
  if (!d) return;
  if (!d.jobs.length) { toast('Belum ada skrip yang dijalankan'); return; }
  sheet('Proses skrip', d.jobs.slice(0, 8).map(j => ({
    label: j.name + (j.running ? ' • berjalan' : j.killed ? ' • dihentikan' : ' • kode ' + j.code),
    icon: j.running ? 'play_circle' : (j.code === 0 && !j.killed ? 'check_circle' : 'error'),
    fn: () => openTerminal(j)
  })));
}

let installEv = null;
bindTerminalZoom();
window.addEventListener('resize', fitActiveWebTerminal);
if (window.visualViewport) window.visualViewport.addEventListener('resize', fitActiveWebTerminal);
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEv = e; });
window.addEventListener('appinstalled', () => { installEv = null; toast('Aplikasi terpasang'); });
async function doInstall() {
  if (!installEv) return;
  const ev = installEv;
  installEv = null;
  ev.prompt();
  try { await ev.userChoice; } catch (e) { /* abaikan */ }
}

function boot() {
  const fr = () => document.documentElement.classList.add('fr');
  if (document.fonts && document.fonts.load) {
    document.fonts.load('24px "Material Symbols Rounded"', 'folder').then(fr, fr);
    setTimeout(fr, 3000);
  } else fr();
  try {
    if (window.dayjs) {
      if (window.dayjs_plugin_relativeTime) window.dayjs.extend(window.dayjs_plugin_relativeTime);
      window.dayjs.locale('id');
    }
  } catch (e) { /* tanpa dayjs */ }
  $('#lgTitle').textContent = (document.body.dataset.host || 'VPS') + ' panel';
  $('#panelBrand').textContent = (document.body.dataset.host || 'VPS') + ' panel';
  document.title = (document.body.dataset.host || 'VPS') + ' panel';
  wire();
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (!S.token) { showLogin(); return; }
  api('GET', '/ping', undefined, { quiet: true }).then(d => {
    S.sys = d;
    S.scope = d.scope;
    showApp();
    startAt(hashDec() || S.scope);
  }).catch(e => showLogin(e.status === 401 ? 'Sesi habis, masuk lagi' : e.message));
}
boot();
})();
