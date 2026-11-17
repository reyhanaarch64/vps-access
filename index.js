'use strict';
// vpsAcces: personal VPS administration panel
// mode scope: default /root, pakai --scope=full buat akses seluruh /
const express = require('express');
const Busboy = require('busboy');
const archiver = require('archiver');
const extract = require('extract-zip');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { spawn, execFileSync } = require('child_process');
const { StringDecoder } = require('string_decoder');
const pty = require('node-pty');
const { WebSocketServer, WebSocket } = require('ws');
const { createCopilotApi } = require('./copilot');

let copilotApi = null;

const PORT = 9900;
const HOST = '0.0.0.0';
const BLOCK = fs.realpathSync(__dirname);
const flag = (process.argv.find(a => a.startsWith('--scope=')) || '--scope=root').split('=')[1];
const SCOPE = flag === 'full' ? '/' : fs.realpathSync('/root');
const MAX_READ = 5 * 1024 * 1024;
const MAX_FAIL = 5;
const BAN_MS = 15 * 60 * 1000;
const TICKET_MS = 5 * 60 * 1000;
const WS_TICKET_MS = 120 * 1000;
const MAX_TERMINALS = 8;
const MEDIA_RE = /\.(png|jpe?g|gif|webp|bmp|ico|svg|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|flac|aac)$/i;

const TOKEN = fs.readFileSync(path.join(__dirname, 'token.txt'), 'utf8').trim();
if (TOKEN.length < 8) {
  console.error('token.txt kosong atau kurang dari 8 karakter');
  process.exit(1);
}
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const TOKEN_HASH = sha(TOKEN);
const sameToken = t => crypto.timingSafeEqual(sha(t), TOKEN_HASH);
function normIp(ip) {
  ip = String(ip || '');
  if (ip.startsWith('::ffff:')) return ip.slice(7);
  if (ip === '::1') return '127.0.0.1';
  return ip;
}

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const CODE_MSG = {
  ENOENT: [404, 'tidak ditemukan'], EACCES: [403, 'izin ditolak'], EPERM: [403, 'izin ditolak'],
  EEXIST: [409, 'sudah ada'], ENOTDIR: [400, 'bukan folder'], EISDIR: [400, 'ini folder'],
  ENOTEMPTY: [409, 'folder tidak kosong'], ENOSPC: [507, 'disk penuh'], EROFS: [403, 'filesystem read-only']
};
function describeErr(e) {
  if (e instanceof HttpError) return { status: e.status, msg: e.message };
  if (e.type === 'entity.parse.failed') return { status: 400, msg: 'json tidak valid' };
  if (e.type === 'entity.too.large') return { status: 413, msg: 'body terlalu besar' };
  const c = CODE_MSG[e.code];
  if (c) return { status: c[0], msg: c[1] };
  return { status: 500, msg: e.message || 'error' };
}

// cek area: scope, folder project sendiri, dan induknya
const inScope = p => SCOPE === '/' || p === SCOPE || p.startsWith(SCOPE + '/');
const inBlock = p => p === BLOCK || p.startsWith(BLOCK + '/');
const coversBlock = p => p === '/' || p === BLOCK || BLOCK.startsWith(p + '/');

async function realExisting(abs) {
  let cur = abs;
  const rest = [];
  for (;;) {
    try {
      const rp = await fsp.realpath(cur);
      return rest.length ? path.join(rp, ...rest.reverse()) : rp;
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      try {
        await fsp.lstat(cur);
        throw new HttpError(400, 'symlink rusak: ' + cur);
      } catch (e2) {
        if (e2 instanceof HttpError) throw e2;
      }
      const parent = path.dirname(cur);
      if (parent === cur) throw e;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

async function realOf(input, follow) {
  if (typeof input !== 'string' || !input.length || input.includes('\0')) throw new HttpError(400, 'path tidak valid');
  const abs = path.resolve('/', input);
  if (!follow && abs !== '/') {
    const parent = await realExisting(path.dirname(abs));
    return path.join(parent, path.basename(abs));
  }
  return realExisting(abs);
}

// semua path wajib lewat sini sebelum disentuh
async function guard(input, o = {}) {
  const real = await realOf(input, o.follow !== false);
  if (!inScope(real)) throw new HttpError(403, 'di luar area yang diizinkan');
  if (inBlock(real)) throw new HttpError(403, 'folder ini dilindungi');
  if (o.destructive && (coversBlock(real) || real === SCOPE)) throw new HttpError(403, 'folder ini dilindungi');
  return real;
}

const asList = v => {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v) && v.length && v.every(x => typeof x === 'string')) return v;
  throw new HttpError(400, 'daftar path tidak valid');
};
const lstatOrNull = async p => {
  try { return await fsp.lstat(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
const exists = async p => !!(await lstatOrNull(p));
const validName = n => typeof n === 'string' && n.length > 0 && n.length <= 255 && !n.includes('/') && !n.includes('\0') && n !== '.' && n !== '..';
const rand = () => crypto.randomBytes(6).toString('hex');
const batchRes = r => Object.assign({}, r, { success: r.failed.length === 0 });

async function eachItem(list, fn) {
  const ok = [];
  const failed = [];
  for (const it of list) {
    try {
      const r = await fn(it);
      ok.push(r === undefined ? it : r);
    } catch (e) {
      failed.push({ path: typeof it === 'string' ? it : (it && it.path) || '?', error: describeErr(e).msg });
    }
  }
  return { ok, failed };
}

async function freeName(dir, name, tag) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const cand = base + ' (' + tag + (i > 1 ? ' ' + i : '') + ')' + ext;
    if (!(await exists(path.join(dir, cand)))) return cand;
  }
}

async function dirOf(to) {
  const d = await guard(to);
  if (!(await fsp.stat(d)).isDirectory()) throw new HttpError(400, 'tujuan bukan folder');
  return d;
}

async function describe(dir, name) {
  const full = path.join(dir, name);
  let st;
  try { st = await fsp.lstat(full); } catch (e) { return null; }
  const it = { name, type: st.isDirectory() ? 'dir' : 'file', size: st.size, mtime: st.mtimeMs, mode: (st.mode & 0o7777).toString(8) };
  if (st.isSymbolicLink()) {
    it.link = true;
    try {
      it.target = await fsp.readlink(full);
      const t = await fsp.stat(full);
      it.type = t.isDirectory() ? 'dir' : 'file';
      it.size = t.size;
    } catch (e) { it.broken = true; }
  }
  return it;
}

// anti brute force: salah token 5x, ip diblok 15 menit
const fails = new Map();
const tickets = new Map();
const websocketTickets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of fails) if (v.until < now && now - v.last > BAN_MS) fails.delete(k);
  for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
  for (const [k, v] of websocketTickets) if (v.exp < now) websocketTickets.delete(k);
}, 10 * 60 * 1000).unref();

function auth(req, res, next) {
  const ip = req.socket.remoteAddress || 'x';
  const now = Date.now();
  let f = fails.get(ip);
  if (f && f.until > now) {
    const mnt = Math.ceil((f.until - now) / 60000);
    res.set('Retry-After', String(Math.ceil((f.until - now) / 1000)));
    return res.status(429).json({ error: 'terlalu banyak percobaan salah, coba lagi ' + mnt + ' menit lagi' });
  }
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) return res.status(401).json({ error: 'token wajib (header Authorization: Bearer ...)' });
  if (sameToken(m[1])) { fails.delete(ip); return next(); }
  if (!f || now - f.last > BAN_MS) f = { n: 0, until: 0, last: now };
  f.n++;
  f.last = now;
  if (f.n >= MAX_FAIL) { f.until = now + BAN_MS; f.n = 0; }
  fails.set(ip, f);
  console.log('[auth] token salah dari', ip, 'percobaan', f.n);
  return res.status(401).json({ error: 'token salah' });
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; font-src https://fonts.gstatic.com https://cdn.jsdelivr.net; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  });
  next();
});
// JSON body diparsing setelah autentikasi endpoint API.

const PUB = path.join(__dirname, 'public');
const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
app.get(['/', '/index.html'], wrap(async (req, res) => {
  const html = (await fsp.readFile(path.join(PUB, 'index.html'), 'utf8')).replace(/\{\{HOSTNAME\}\}/g, escHtml(os.hostname()));
  res.type('html').set('Cache-Control', 'no-cache').send(html);
}));
app.get('/manifest.webmanifest', (req, res) => {
  const host = os.hostname();
  res.type('application/manifest+json').set('Cache-Control', 'no-cache').send(JSON.stringify({
    id: '/', name: host + ' panel', short_name: host + ' panel', description: 'Panel administrasi VPS ' + host,
    start_url: '/', scope: '/', display: 'standalone', orientation: 'any', lang: 'id',
    background_color: '#f2f2f7', theme_color: '#f2f2f7', categories: ['utilities', 'productivity'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  }));
});
// Semua request API diautentikasi sebelum body parser maupun static fallback.
app.use('/api', auth);
app.use('/api', express.json({ limit: '25mb' }));
app.use(express.static(PUB, { index: false, dotfiles: 'ignore', maxAge: 0 }));


// ===== public file shares (URL stabil per path) =====
const PUBLIC_DB = path.join(__dirname, 'public_file.json');
let publicShares = { files: {} }; // path -> { slug, name, active, createdAt, updatedAt, hits, lastAccess }

function loadPublicShares() {
  try {
    const raw = fs.readFileSync(PUBLIC_DB, 'utf8');
    const data = JSON.parse(raw);
    if (data && data.files && typeof data.files === 'object') publicShares = data;
    else publicShares = { files: {} };
  } catch (e) {
    publicShares = { files: {} };
  }
}
function savePublicShares() {
  const tmp = PUBLIC_DB + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(publicShares, null, 2));
  fs.renameSync(tmp, PUBLIC_DB);
}
loadPublicShares();

// hapus entri publikasi buat path yang dihapus (termasuk isi folder), jadi slug baru kalau dibuat lagi
function dropPublicUnder(real) {
  let changed = false;
  for (const p of Object.keys(publicShares.files)) {
    if (p === real || p.startsWith(real + '/')) {
      delete publicShares.files[p];
      changed = true;
    }
  }
  if (changed) {
    try { savePublicShares(); } catch (e) { /* abaikan */ }
  }
}

function newPublicSlug() {
  // random 10 hex; pastikan belum dipakai
  for (let i = 0; i < 8; i++) {
    const s = crypto.randomBytes(5).toString('hex');
    let used = false;
    for (const e of Object.values(publicShares.files)) {
      if (e.slug === s) { used = true; break; }
    }
    if (!used) return s;
  }
  return crypto.randomBytes(8).toString('hex');
}
function publicUrl(req, slug, name) {
  const host = req.get('x-forwarded-host') || req.get('host') || (HOST + ':' + PORT);
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const safe = encodeURIComponent(name).replace(/%2F/gi, '');
  return proto + '://' + host + '/p/' + slug + '/' + safe;
}
function mimeByName(name) {
  const ext = String(name).toLowerCase().split('.').pop();
  const map = {
    js: 'application/javascript; charset=utf-8', mjs: 'application/javascript; charset=utf-8',
    cjs: 'application/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
    css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
    md: 'text/markdown; charset=utf-8', markdown: 'text/markdown; charset=utf-8',
    txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
    xml: 'application/xml; charset=utf-8', svg: 'image/svg+xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
    pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', tgz: 'application/gzip',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
    wasm: 'application/wasm', map: 'application/json; charset=utf-8', sh: 'text/x-shellscript; charset=utf-8',
    py: 'text/x-python; charset=utf-8', ts: 'text/typescript; charset=utf-8', go: 'text/plain; charset=utf-8'
  };
  return map[ext] || 'application/octet-stream';
}

// ===== publikasi folder: daftar isi + download, sumbernya folder asli (live) =====
const globCache = new Map();
function globRe(g) {
  let re = globCache.get(g);
  if (!re) {
    re = new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');
    globCache.set(g, re);
  }
  return re;
}

// daftar pengecualian: pisah baris atau koma, nama (".git", "*.log") atau path relatif ("sub/cache")
function normExclude(v) {
  const raw = Array.isArray(v) ? v : String(v || '').split(/[\n,]/);
  const out = [];
  for (let x of raw) {
    x = String(x).trim().replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!x || x.length > 200 || x.includes('\0') || out.includes(x)) continue;
    out.push(x);
    if (out.length >= 100) break;
  }
  return out;
}

// rel = path relatif dari folder publikasi, tanpa slash di depan
function isExcluded(rel, pats) {
  if (!rel || !pats || !pats.length) return false;
  const segs = rel.split('/');
  for (const pat of pats) {
    const re = globRe(pat);
    if (pat.includes('/')) {
      for (let i = 1; i <= segs.length; i++) if (re.test(segs.slice(0, i).join('/'))) return true;
    } else if (segs.some(sg => re.test(sg))) return true;
  }
  return false;
}

// path harus tetap di dalam folder publikasi (symlink keluar ditolak), bukan folder panel, dan tidak dikecualikan
async function shareResolve(root, segs, e) {
  const rel = segs.join('/');
  if (rel && isExcluded(rel, e.exclude)) return null;
  let real;
  try { real = await fsp.realpath(path.join(root, ...segs)); } catch (err) { return null; }
  if (real !== root && !real.startsWith(root + '/')) return null;
  if (inBlock(real)) return null;
  if (real !== root && isExcluded(real.slice(root.length + 1), e.exclude)) return null;
  return real;
}

async function shareList(root, dir, e) {
  let names;
  try { names = await fsp.readdir(dir); } catch (err) { return { items: [], truncated: false }; }
  const items = [];
  let truncated = false;
  for (const name of names) {
    const abs = path.join(dir, name);
    if (isExcluded(abs.slice(root.length + 1), e.exclude)) continue;
    let real;
    try { real = await fsp.realpath(abs); } catch (err) { continue; }
    if (real === root || !real.startsWith(root + '/') || inBlock(real)) continue;
    if (isExcluded(real.slice(root.length + 1), e.exclude)) continue;
    let st;
    try { st = await fsp.stat(real); } catch (err) { continue; }
    const isDir = st.isDirectory();
    if (!isDir && !st.isFile()) continue;
    if (isDir && !e.recursive) continue;
    items.push({ name, isDir, size: st.size, mtime: st.mtimeMs });
    if (items.length >= 5000) { truncated = true; break; }
  }
  items.sort((a, b) => (a.isDir === b.isDir ? 0 : a.isDir ? -1 : 1) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return { items, truncated };
}

const shareEsc = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
function shareBytes(n) {
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return (n >= 100 ? n.toFixed(0) : n.toFixed(1)).replace(/\.0$/, '') + ' ' + u[i];
}
function shareDate(ms) {
  const d = new Date(ms);
  const p = x => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

const SHARE_CSS = `
:root{--bg:#f6f7f9;--card:#fff;--text:#1b1f24;--sub:#6b7480;--line:#e6e9ee;--accent:#2563eb;--hover:#f1f4f9}
@media(prefers-color-scheme:dark){:root{--bg:#0f1216;--card:#171b21;--text:#e7eaee;--sub:#8b95a1;--line:#262c35;--accent:#6ea0ff;--hover:#1d232b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:900px;margin:0 auto;padding:28px 16px 40px}
h1{margin:0 0 6px;font-size:22px;word-break:break-word}
.crumbs{font-size:14px;color:var(--sub);word-break:break-word}
.crumbs a{color:var(--accent);text-decoration:none}
.crumbs a:hover{text-decoration:underline}
.crumbs .sep{margin:0 6px;opacity:.6}
.crumbs .cur{color:var(--text)}
.meta{margin:10px 0 14px;font-size:13px;color:var(--sub)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
table{width:100%;border-collapse:collapse}
th{padding:10px 14px;text-align:left;font-size:11px;font-weight:600;letter-spacing:.4px;text-transform:uppercase;color:var(--sub);border-bottom:1px solid var(--line)}
th.s{text-align:right}
td{padding:0;border-bottom:1px solid var(--line)}
tr:last-child td{border-bottom:0}
tbody tr:hover{background:var(--hover)}
td.n a{display:flex;align-items:center;gap:10px;padding:11px 14px;color:var(--text);text-decoration:none;word-break:break-all}
td.s,td.m{padding:0 14px;color:var(--sub);font-size:13px;white-space:nowrap}
td.s{text-align:right;width:90px}
td.m{width:150px}
.ic{flex:none;width:20px;height:20px;background:center/contain no-repeat}
.ic.dir{background-image:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path fill='%23f5b942' d='M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z'/></svg>")}
.ic.file{background-image:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path fill='%2394a3b8' d='M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm0 1.5L18.5 8H14V3.5z'/></svg>")}
.ic.up{background-image:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path fill='%2394a3b8' d='M12 4l-8 8h5v8h6v-8h5z'/></svg>")}
.empty{padding:30px;text-align:center;color:var(--sub)}
footer{margin-top:14px;font-size:12px;color:var(--sub);text-align:center}
@media(max-width:560px){th.m,td.m{display:none}}
.bar{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 14px}
.btn{display:inline-flex;align-items:center;justify-content:center;height:40px;padding:0 16px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--accent);font:600 14px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-decoration:none;cursor:pointer}
.btn:hover{background:var(--hover)}
.wrap.wide{max-width:1200px}
.code{display:flex;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.code pre{margin:0;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:4}
.gut{flex:none;padding:12px 10px 12px 14px;text-align:right;color:var(--sub);user-select:none;-webkit-user-select:none;border-right:1px solid var(--line);background:var(--hover)}
.src{flex:1;min-width:0;overflow-x:auto;padding:12px 14px;white-space:pre}
.note{padding:30px 16px;text-align:center;color:var(--sub)}
`;

function renderShareHtml(e, slug, segs, items, truncated) {
  const base = '/p/' + slug + '/';
  const enc = a => a.map(encodeURIComponent).join('/');
  const here = segs.length ? enc(segs) + '/' : '';
  const rootName = e.name || 'folder';
  const curName = segs.length ? segs[segs.length - 1] : rootName;
  const crumbs = shareCrumbs(e, slug, segs);
  let nd = 0, nf = 0, total = 0;
  const rows = [];
  if (segs.length) {
    const up = segs.length > 1 ? base + enc(segs.slice(0, -1)) + '/' : base;
    rows.push('<tr><td class="n" colspan="3"><a href="' + up + '"><i class="ic up"></i><span>..</span></a></td></tr>');
  }
  for (const it of items) {
    const href = base + here + encodeURIComponent(it.name) + (it.isDir ? '/' : '');
    if (it.isDir) nd++; else { nf++; total += it.size; }
    rows.push('<tr><td class="n"><a href="' + href + '"><i class="ic ' + (it.isDir ? 'dir' : 'file') + '"></i><span>' + shareEsc(it.name) + '</span></a></td>' +
      '<td class="s">' + (it.isDir ? '' : shareBytes(it.size)) + '</td><td class="m">' + shareDate(it.mtime) + '</td></tr>');
  }
  const meta = (e.recursive ? nd + ' folder · ' : '') + nf + ' file · ' + shareBytes(total) + (truncated ? ' · hanya 5000 item pertama yang ditampilkan' : '');
  const body = items.length
    ? '<table><thead><tr><th>Nama</th><th class="s">Ukuran</th><th class="m">Diubah</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>'
    : (segs.length ? '<table><tbody>' + rows.join('') + '</tbody></table>' : '') + '<div class="empty">Folder ini kosong</div>';
  return '<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
    '<title>' + shareEsc(curName) + '</title><style>' + SHARE_CSS + '</style></head><body><div class="wrap"><h1>' + shareEsc(curName) + '</h1>' +
    '<div class="crumbs">' + crumbs + '</div><div class="meta">' + shareEsc(meta) + '</div>' +
    (items.length ? '<div class="bar"><a class="btn" href="' + base + here + '?zip=1">' + (segs.length ? 'Unduh folder ini (.zip)' : 'Unduh semua (.zip)') + '</a></div>' : '') +
    '<div class="card">' + body + '</div>' +
    '<footer>' + (e.recursive ? 'Termasuk sub folder' : 'Hanya isi folder ini') + '</footer></div></body></html>';
}

function shareCrumbs(e, slug, segs) {
  const base = '/p/' + slug + '/';
  const enc = a => a.map(encodeURIComponent).join('/');
  const rootName = e.name || 'folder';
  let crumbs = segs.length ? '<a href="' + base + '">' + shareEsc(rootName) + '</a>' : '<span class="cur">' + shareEsc(rootName) + '</span>';
  segs.forEach((sg, i) => {
    crumbs += '<span class="sep">/</span>';
    if (i === segs.length - 1) crumbs += '<span class="cur">' + shareEsc(sg) + '</span>';
    else crumbs += '<a href="' + base + enc(segs.slice(0, i + 1)) + '/">' + shareEsc(sg) + '</a>';
  });
  return crumbs;
}

const SHARE_VIEW_MAX = 1024 * 1024;

// cek file teks (utf-8 valid, tanpa byte NUL). hasil: { text } / { big: true } / null kalau bukan teks
async function shareTextProbe(real, size) {
  let fh;
  try {
    fh = await fsp.open(real, 'r');
    const big = size > SHARE_VIEW_MAX;
    const len = big ? 8192 : size;
    const buf = Buffer.alloc(len);
    const r = await fh.read(buf, 0, len, 0);
    const data = buf.subarray(0, r.bytesRead);
    if (data.includes(0)) return null;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data, { stream: big });
    return big ? { big: true } : { text };
  } catch (err) {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function renderShareText(e, slug, segs, v, size, nonce) {
  const base = '/p/' + slug + '/';
  const enc = a => a.map(encodeURIComponent).join('/');
  const fname = segs[segs.length - 1];
  const parent = segs.length > 1 ? base + enc(segs.slice(0, -1)) + '/' : base;
  const dl = base + enc(segs) + '?dl=1';
  let body, meta, copyBtn = '';
  if (v.big) {
    meta = shareBytes(size);
    body = '<div class="card"><div class="note">File terlalu besar buat ditampilkan (maks ' + shareBytes(SHARE_VIEW_MAX) + '). Unduh aja filenya.</div></div>';
  } else {
    const lines = v.text.split(/\r\n|\r|\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    meta = lines.length + ' baris · ' + shareBytes(size);
    if (!lines.length) {
      body = '<div class="card"><div class="note">File kosong</div></div>';
    } else {
      const nums = [];
      for (let i = 1; i <= lines.length; i++) nums.push(i);
      body = '<div class="code"><pre class="gut" aria-hidden="true">' + nums.join('\n') + '</pre><pre class="src"><code id="code">' + shareEsc(v.text) + '</code></pre></div>';
      copyBtn = '<button class="btn" id="cp" type="button">Salin teks</button>';
    }
  }
  const script = copyBtn ? '<script nonce="' + nonce + '">(function(){' +
    'var b=document.getElementById("cp"),c=document.getElementById("code");' +
    'function done(ok){b.textContent=ok?"Tersalin":"Gagal salin";setTimeout(function(){b.textContent="Salin teks"},1500)}' +
    'function fallback(t){try{var a=document.createElement("textarea");a.value=t;a.setAttribute("readonly","");a.style.position="fixed";a.style.opacity="0";document.body.appendChild(a);a.select();var ok=document.execCommand("copy");document.body.removeChild(a);done(ok)}catch(x){done(false)}}' +
    'b.addEventListener("click",function(){var t=c.textContent;' +
    'if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){done(true)},function(){fallback(t)})}else{fallback(t)}});' +
    '})();</script>' : '';
  return '<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
    '<title>' + shareEsc(fname) + '</title><style>' + SHARE_CSS + '</style></head><body><div class="wrap wide"><h1>' + shareEsc(fname) + '</h1>' +
    '<div class="crumbs">' + shareCrumbs(e, slug, segs) + '</div><div class="meta">' + shareEsc(meta) + '</div>' +
    '<div class="bar">' + copyBtn + '<a class="btn" href="' + dl + '">Unduh file</a><a class="btn" href="' + parent + '">Kembali</a></div>' +
    body + '</div>' + script + '</body></html>';
}

const SHARE_ZIP_MAX_FILES = 20000;
const SHARE_ZIP_MAX_BYTES = 512 * 1024 * 1024;
let shareZipBusy = 0;

// kumpulin file buat zip, aturan exclude dan symlink sama kayak daftar isi. null kalau kegedean
async function shareZipCollect(root, startReal, startRel, e) {
  const files = [];
  let total = 0;
  let over = false;
  async function walk(dirReal, relShare, relZip, chain) {
    let names;
    try { names = await fsp.readdir(dirReal); } catch (err) { return; }
    for (const name of names) {
      if (over) return;
      const nShare = relShare ? relShare + '/' + name : name;
      if (isExcluded(nShare, e.exclude)) continue;
      let real;
      try { real = await fsp.realpath(path.join(dirReal, name)); } catch (err) { continue; }
      if (real === root || !real.startsWith(root + '/') || inBlock(real)) continue;
      if (isExcluded(real.slice(root.length + 1), e.exclude)) continue;
      let st;
      try { st = await fsp.stat(real); } catch (err) { continue; }
      const nZip = relZip ? relZip + '/' + name : name;
      if (st.isDirectory()) {
        // symlink yang muter balik ke folder induk dilewati
        if (!e.recursive || chain.has(real)) continue;
        chain.add(real);
        await walk(real, nShare, nZip, chain);
        chain.delete(real);
      } else if (st.isFile()) {
        files.push({ real, name: nZip });
        total += st.size;
        if (files.length > SHARE_ZIP_MAX_FILES || total > SHARE_ZIP_MAX_BYTES) { over = true; return; }
      }
    }
  }
  await walk(startReal, startRel, '', new Set([startReal]));
  return over ? null : { files, total };
}

async function shareServeZip(req, res, e, root, real, segs) {
  const top = segs.length ? segs[segs.length - 1] : (e.name || path.basename(root) || 'folder');
  res.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox"
  });
  res.attachment(top + '.zip');
  if (req.method === 'HEAD') return res.end();
  if (shareZipBusy >= 2) {
    res.removeHeader('Content-Disposition');
    res.set('Retry-After', '5');
    return res.status(429).type('text/plain').send('server lagi sibuk bikin zip, coba lagi sebentar');
  }
  shareZipBusy++;
  let released = false;
  const release = () => { if (!released) { released = true; shareZipBusy--; } };
  try {
    const got = await shareZipCollect(root, real, segs.join('/'), e);
    if (!got) {
      release();
      res.removeHeader('Content-Disposition');
      return res.status(413).type('text/plain').send('folder terlalu besar buat di-zip (maks ' + SHARE_ZIP_MAX_FILES + ' file / ' + shareBytes(SHARE_ZIP_MAX_BYTES) + ')');
    }
    shareHit(e);
    const archive = archiver('zip', { zlib: { level: 1 } });
    archive.on('warning', () => {});
    archive.on('error', () => { release(); res.destroy(); });
    res.on('close', () => {
      if (!res.writableFinished) archive.abort();
      release();
    });
    archive.pipe(res);
    for (const f of got.files) archive.file(f.real, { name: top + '/' + f.name });
    archive.finalize();
  } catch (err) {
    release();
    if (!res.headersSent) res.status(500).type('text/plain').send('gagal bikin zip');
    else res.destroy();
  }
}

function shareHit(e) {
  e.hits = (e.hits || 0) + 1;
  e.lastAccess = Date.now();
  try { savePublicShares(); } catch (err) { /* abaikan */ }
}

async function serveDirShare(req, res, e, root) {
  if (root === '/') return res.status(404).send('tidak ditemukan');
  const rst = await lstatOrNull(root);
  if (!rst || !rst.isDirectory()) return res.status(404).send('folder tidak ada');
  const segs = String(req.params[0] || '').split('/').filter(Boolean);
  if (segs.some(sg => sg === '.' || sg === '..' || sg.includes('\0'))) return res.status(404).send('tidak ditemukan');
  // mode biasa: cuma isi folder, sub folder tidak bisa dibuka
  if (!e.recursive && segs.length > 1) return res.status(404).send('tidak ditemukan');
  const real = await shareResolve(root, segs, e);
  if (!real) return res.status(404).send('tidak ditemukan');
  let st;
  try { st = await fsp.stat(real); } catch (err) { return res.status(404).send('tidak ditemukan'); }
  if (st.isDirectory()) {
    if (!e.recursive && real !== root) return res.status(404).send('tidak ditemukan');
    const url = req.originalUrl.split('?')[0];
    if (!url.endsWith('/')) return res.redirect(302, url + '/');
    if (req.query.zip !== undefined) return shareServeZip(req, res, e, root, real, segs);
    const { items, truncated } = await shareList(root, real, e);
    shareHit(e);
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    });
    return res.send(renderShareHtml(e, e.slug, segs, items, truncated));
  }
  if (!st.isFile()) return res.status(404).send('tidak ditemukan');
  // browser buka file teks: masuk halaman lihat kode. curl/wget/fetch (Accept bukan html) tetap dapat file mentah
  const wantsPage = /text\/html/i.test(req.get('accept') || '') && req.query.dl === undefined;
  if (wantsPage && segs.length) {
    const v = await shareTextProbe(real, st.size);
    if (v) {
      shareHit(e);
      const nonce = crypto.randomBytes(16).toString('base64');
      res.set({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Vary': 'Accept',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      });
      return res.send(renderShareText(e, e.slug, segs, v, st.size, nonce));
    }
  }
  shareHit(e);
  const fname = segs.length ? segs[segs.length - 1] : path.basename(real);
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox"
  });
  res.vary('Accept');
  res.download(real, fname, { dotfiles: 'allow' }, err => {
    if (err && !res.headersSent) res.status(404).end();
  });
}

// url publikasi: file /p/slug/nama, folder /p/slug/
function entryUrl(req, e, key) {
  return publicUrl(req, e.slug, e.type === 'dir' ? '' : (e.name || path.basename(key)));
}

// publik, tanpa token
app.get(['/p/:slug', '/p/:slug/*'], wrap(async (req, res) => {
  const slug = String(req.params.slug || '').toLowerCase();
  if (!/^[a-f0-9]{8,16}$/.test(slug)) return res.status(404).send('tidak ditemukan');
  let entry = null, filePath = null;
  for (const [p, e] of Object.entries(publicShares.files)) {
    if (e.slug === slug) { entry = e; filePath = p; break; }
  }
  if (!entry || !entry.active) return res.status(404).send('tidak dipublikasikan');
  if (entry.type === 'dir') {
    let root;
    try { root = await guard(filePath); } catch (e) { return res.status(404).send('tidak ditemukan'); }
    return serveDirShare(req, res, entry, root);
  }
  let real;
  try { real = await guard(filePath); } catch (e) { return res.status(404).send('tidak ditemukan'); }
  const st = await lstatOrNull(real);
  if (!st || !st.isFile()) return res.status(404).send('bukan file');
  entry.hits = (entry.hits || 0) + 1;
  entry.lastAccess = Date.now();
  try { savePublicShares(); } catch (e) { /* abaikan */ }
  res.set({
    'Content-Type': mimeByName(entry.name || path.basename(real)),
    'Content-Length': String(st.size),
    'Content-Disposition': 'inline; filename="' + String(entry.name || path.basename(real)).replace(/["\\]/g, '_') + '"',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Cache-Control': 'public, max-age=120',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox"
  });
  res.sendFile(real, { dotfiles: 'allow' }, err => {
    if (err && !res.headersSent) res.status(404).end();
  });
}));
app.options(['/p/:slug', '/p/:slug/*'], (req, res) => {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400'
  }).status(204).end();
});

app.get('/api/public', wrap(async (req, res) => {
  const items = [];
  for (const [filePath, e] of Object.entries(publicShares.files)) {
    const st = await lstatOrNull(filePath);
    const isDir = e.type === 'dir';
    items.push({
      path: filePath,
      name: e.name || path.basename(filePath),
      type: isDir ? 'dir' : 'file',
      recursive: isDir ? !!e.recursive : undefined,
      exclude: isDir ? (e.exclude || []) : undefined,
      slug: e.slug,
      active: !!e.active,
      url: entryUrl(req, e, filePath),
      createdAt: e.createdAt || null,
      updatedAt: e.updatedAt || null,
      hits: e.hits || 0,
      lastAccess: e.lastAccess || null,
      exists: !!(st && (isDir ? st.isDirectory() : st.isFile())),
      size: st && st.isFile() ? st.size : null
    });
  }
  items.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
  res.json({ items });
}));

app.post('/api/public/publish', wrap(async (req, res) => {
  const body = req.body || {};
  const input = body.path;
  if (typeof input !== 'string') throw new HttpError(400, 'path wajib');
  const real = await guard(input);
  const st = await fsp.lstat(real);
  const isDir = st.isDirectory();
  if (!isDir && !st.isFile()) throw new HttpError(400, 'hanya file atau folder yang bisa dipublikasikan');
  if (isDir && real === '/') throw new HttpError(400, 'folder / terlalu luas untuk dipublikasikan');
  const name = path.basename(real);
  const now = Date.now();
  let e = publicShares.files[real];
  // jenisnya berubah (file jadi folder atau sebaliknya) → dianggap entri baru
  if (e && (e.type === 'dir') !== isDir) e = null;
  if (!e) {
    // entri baru / setelah dihapus dari data → slug random baru
    e = { slug: newPublicSlug(), name, active: true, createdAt: now, updatedAt: now, hits: 0, lastAccess: null };
    if (isDir) { e.type = 'dir'; e.recursive = false; e.exclude = []; }
    publicShares.files[real] = e;
  } else {
    // cabut lalu publish lagi → slug tetap
    e.name = name;
    e.active = true;
    e.updatedAt = now;
    if (!e.slug) e.slug = newPublicSlug();
  }
  if (isDir) {
    if (typeof body.recursive === 'boolean') e.recursive = body.recursive;
    if (body.exclude !== undefined) e.exclude = normExclude(body.exclude);
  }
  savePublicShares();
  res.json({
    ok: true,
    path: real,
    name: e.name,
    type: isDir ? 'dir' : 'file',
    recursive: isDir ? !!e.recursive : undefined,
    exclude: isDir ? e.exclude : undefined,
    slug: e.slug,
    active: true,
    url: entryUrl(req, e, real),
    hits: e.hits || 0
  });
}));

// ubah mode dan pengecualian folder yang sudah dipublikasikan
app.post('/api/public/settings', wrap(async (req, res) => {
  const body = req.body || {};
  if (typeof body.path !== 'string') throw new HttpError(400, 'path wajib');
  const real = await guard(body.path);
  const e = publicShares.files[real];
  if (!e || e.type !== 'dir') throw new HttpError(404, 'folder belum pernah dipublikasikan');
  if (typeof body.recursive === 'boolean') e.recursive = body.recursive;
  if (body.exclude !== undefined) e.exclude = normExclude(body.exclude);
  e.updatedAt = Date.now();
  savePublicShares();
  res.json({ ok: true, path: real, recursive: !!e.recursive, exclude: e.exclude || [] });
}));

app.post('/api/public/unpublish', wrap(async (req, res) => {
  const input = req.body && req.body.path;
  if (typeof input !== 'string') throw new HttpError(400, 'path wajib');
  const real = await guard(input);
  const e = publicShares.files[real];
  if (!e) throw new HttpError(404, 'belum pernah dipublikasikan');
  e.active = false;
  e.updatedAt = Date.now();
  savePublicShares();
  res.json({
    ok: true,
    path: real,
    name: e.name,
    slug: e.slug,
    active: false,
    url: entryUrl(req, e, real)
  });
}));

// hapus entri dari database publikasi (bukan file fisik) → publish lagi dapat URL baru
app.post('/api/public/remove', wrap(async (req, res) => {
  const input = req.body && req.body.path;
  if (typeof input !== 'string') throw new HttpError(400, 'path wajib');
  const real = await guard(input);
  const e = publicShares.files[real];
  if (!e) throw new HttpError(404, 'tidak ada di data publikasi');
  const snapshot = { path: real, name: e.name, slug: e.slug };
  delete publicShares.files[real];
  savePublicShares();
  res.json({ ok: true, removed: snapshot });
}));

app.get('/dl/:id', (req, res) => {
  const t = tickets.get(req.params.id);
  if (!t || t.exp < Date.now()) { tickets.delete(req.params.id); return res.status(404).send('tiket kedaluwarsa'); }
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  const cb = err => { if (err && !res.headersSent) res.status(404).end(); };
  if (t.inline) res.sendFile(t.real, { dotfiles: 'allow' }, cb);
  else res.download(t.real, path.basename(t.real), { dotfiles: 'allow' }, cb);
});

app.get('/api/ping', wrap(async (req, res) => {
  let disk = null;
  try {
    const s = await fsp.statfs('/');
    disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch (e) { /* abaikan */ }
  res.json({
    ok: true, hostname: os.hostname(), scope: SCOPE, full: SCOPE === '/', uptime: os.uptime(),
    load: os.loadavg(), mem: { total: os.totalmem(), free: os.freemem() }, disk,
    node: process.version, platform: os.platform() + ' ' + os.release()
  });
}));


// process monitoring menggunakan /proc agar tidak perlu menjalankan `ps` berulang kali.
const processCpuSamples = new Map();
const terminalSessions = new Map();
const userNames = new Map();
let lastSystemCpu = null;
let clockTicks = 100;
try { clockTicks = Math.max(1, parseInt(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim(), 10) || 100); } catch (e) { /* default Linux umumnya 100 */ }

function loadUserNames() {
  try {
    for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
      const p = line.split(':');
      if (p.length >= 3) userNames.set(Number(p[2]), p[0]);
    }
  } catch (e) { /* gunakan UID numerik */ }
}
loadUserNames();

function parseProcStat(raw) {
  const a = raw.lastIndexOf(')');
  if (a < 0) throw new Error('stat proses tidak valid');
  const comm = raw.slice(raw.indexOf('(') + 1, a);
  const f = raw.slice(a + 2).trim().split(/\s+/);
  return {
    name: comm, state: f[0] || '?', ppid: Number(f[1]) || 0,
    cpuTicks: (Number(f[11]) || 0) + (Number(f[12]) || 0),
    startTicks: Number(f[19]) || 0
  };
}

async function readProcess(pid, now) {
  const dir = '/proc/' + pid;
  try {
    const stat = parseProcStat(await fsp.readFile(path.join(dir, 'stat'), 'utf8'));
    let uid = null, rss = 0;
    try {
      const status = await fsp.readFile(path.join(dir, 'status'), 'utf8');
      const u = status.match(/^Uid:\s+(\d+)/m);
      const r = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
      if (u) uid = Number(u[1]);
      if (r) rss = Number(r[1]) * 1024;
    } catch (e) { /* proses mungkin sudah keluar */ }
    let command = '';
    try { command = (await fsp.readFile(path.join(dir, 'cmdline'))).toString('utf8').replace(/\0/g, ' ').trim(); } catch (e) { /* kernel thread */ }
    let executable = '';
    try { executable = await fsp.readlink(path.join(dir, 'exe')); } catch (e) { /* permission atau proses berakhir */ }
    const previous = processCpuSamples.get(pid);
    const elapsed = previous ? (now - previous.at) / 1000 : 0;
    const cpu = previous && previous.startTicks === stat.startTicks && elapsed > 0 && stat.cpuTicks >= previous.ticks
      ? ((stat.cpuTicks - previous.ticks) / clockTicks / elapsed) * 100 : 0;
    processCpuSamples.set(pid, { ticks: stat.cpuTicks, at: now, startTicks: stat.startTicks });
    return {
      pid, ppid: stat.ppid, name: stat.name, command: (command || stat.name).slice(0, 3000),
      executable, uid, user: uid == null ? '?' : (userNames.get(uid) || String(uid)),
      state: stat.state, cpu: Math.max(0, Math.min(9999, cpu)), rss, startTime: stat.startTicks,
      source: 'global'
    };
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ESRCH' || e.code === 'EACCES') return null;
    return null;
  }
}

function systemCpuUsage() {
  try {
    const line = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0];
    const a = line.trim().split(/\s+/).slice(1, 9).map(Number);
    const total = a.reduce((x, y) => x + y, 0);
    const idle = (a[3] || 0) + (a[4] || 0);
    let value = 0;
    if (lastSystemCpu && total > lastSystemCpu.total) {
      const dt = total - lastSystemCpu.total;
      const di = idle - lastSystemCpu.idle;
      value = Math.max(0, Math.min(100, (1 - di / dt) * 100));
    }
    lastSystemCpu = { total, idle };
    return value;
  } catch (e) { return 0; }
}

async function scanProcesses() {
  const now = Date.now();
  let pids = [];
  try { pids = (await fsp.readdir('/proc')).filter(x => /^\d+$/.test(x)).map(Number); } catch (e) { throw new HttpError(500, 'tidak bisa membaca /proc'); }
  const processes = [];
  for (let i = 0; i < pids.length; i += 48) {
    const part = await Promise.all(pids.slice(i, i + 48).map(pid => readProcess(pid, now)));
    for (const p of part) if (p) processes.push(p);
  }
  const live = new Set(processes.map(p => p.pid));
  for (const pid of processCpuSamples.keys()) if (!live.has(pid)) processCpuSamples.delete(pid);

  const terminalRoots = new Set([...terminalSessions.values()].filter(s => s.running && s.pid > 0).map(s => s.pid));
  for (const job of jobs.values()) {
    if (!job.running) continue;
    try { const legacyPid = Number(fs.readFileSync(job.pidfile, 'utf8').trim()); if (legacyPid > 1) terminalRoots.add(legacyPid); } catch (e) { /* pidfile belum tersedia */ }
  }
  const terminalTree = new Set(terminalRoots);
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of processes) {
      if (!terminalTree.has(p.pid) && terminalTree.has(p.ppid)) { terminalTree.add(p.pid); changed = true; }
    }
  }
  for (const p of processes) if (terminalTree.has(p.pid)) p.source = 'terminal';
  const protectedIds = protectedProcessIds();
  for (const p of processes) p.protected = protectedIds.has(p.pid);

  const memTotal = os.totalmem();
  let memAvailable = os.freemem();
  try {
    const mem = fs.readFileSync('/proc/meminfo', 'utf8');
    const m = mem.match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (m) memAvailable = Number(m[1]) * 1024;
  } catch (e) { /* fallback os.freemem */ }
  const cpu = systemCpuUsage();
  for (const p of processes) p.rssPct = memTotal > 0 ? (p.rss / memTotal) * 100 : 0;
  processes.sort((a, b) => b.cpu - a.cpu || b.rss - a.rss);
  return {
    ok: true, sampledAt: now, cpu, mem: { total: memTotal, available: memAvailable, used: Math.max(0, memTotal - memAvailable) },
    count: processes.length, processes
  };
}

function protectedProcessIds() {
  const protectedIds = new Set([1, process.pid]);
  let pid = process.pid;
  for (let i = 0; i < 32 && pid > 1; i++) {
    try {
      const p = parseProcStat(fs.readFileSync('/proc/' + pid + '/stat', 'utf8'));
      pid = p.ppid;
      if (pid > 0) protectedIds.add(pid);
    } catch (e) { break; }
  }
  return protectedIds;
}

app.get('/api/processes', wrap(async (req, res) => {
  res.json(await scanProcesses());
}));

app.post('/api/processes/:pid/signal', wrap(async (req, res) => {
  const pid = Number(req.params.pid);
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new HttpError(400, 'PID tidak valid');
  const body = req.body || {};
  const signal = body.signal === 'KILL' ? 'SIGKILL' : body.signal === 'TERM' ? 'SIGTERM' : null;
  if (!signal) throw new HttpError(400, 'signal tidak didukung');
  const expectedStart = Number(body.startTime);
  if (!Number.isSafeInteger(expectedStart) || expectedStart < 0) throw new HttpError(400, 'identitas proses tidak valid');
  if (protectedProcessIds().has(pid)) throw new HttpError(403, 'proses panel atau proses sistem inti dilindungi');
  let current;
  try { current = parseProcStat(await fsp.readFile('/proc/' + pid + '/stat', 'utf8')); }
  catch (e) { throw new HttpError(404, 'proses sudah tidak ditemukan'); }
  if (current.startTicks !== expectedStart) throw new HttpError(409, 'PID sudah digunakan proses lain, segarkan daftar');
  try { process.kill(pid, signal); }
  catch (e) {
    if (e.code === 'ESRCH') throw new HttpError(404, 'proses sudah berhenti');
    if (e.code === 'EPERM') throw new HttpError(403, 'hak akses OS tidak mengizinkan menghentikan proses ini');
    throw e;
  }
  res.json({ ok: true, pid, signal });
}));

app.post('/api/terminal-ticket', wrap(async (req, res) => {
  if (terminalSessions.size >= MAX_TERMINALS) throw new HttpError(429, 'maksimal ' + MAX_TERMINALS + ' terminal aktif');
  const id = crypto.randomBytes(24).toString('hex');
  websocketTickets.set(id, { exp: Date.now() + WS_TICKET_MS, ip: normIp(req.socket.remoteAddress) });
  res.json({ ticket: id, expiresIn: WS_TICKET_MS });
}));

app.get('/api/list', wrap(async (req, res) => {
  const dir = await guard(req.query.path || SCOPE);
  if (!(await fsp.stat(dir)).isDirectory()) throw new HttpError(400, 'bukan folder');
  const names = (await fsp.readdir(dir)).filter(n => !inBlock(path.join(dir, n)));
  const items = [];
  for (let i = 0; i < names.length; i += 64) {
    const part = await Promise.all(names.slice(i, i + 64).map(n => describe(dir, n)));
    for (const it of part) if (it) items.push(it);
  }
  // tandai file yang pernah dipublikasi (aktif / nonaktif)
  for (const it of items) {
    if (it.type !== 'file' && it.type !== 'dir') continue;
    let key = path.join(dir, it.name);
    if (it.link) {
      try { key = await fsp.realpath(key); } catch (e) { continue; }
    }
    const e = publicShares.files[key];
    if (e) it.pub = e.active ? 'active' : 'inactive';
  }
  res.json({ path: dir, parent: dir === SCOPE || dir === '/' ? null : path.dirname(dir), scope: SCOPE, items });
}));

app.get('/api/info', wrap(async (req, res) => {
  const real = await guard(req.query.path, { follow: false });
  const st = await fsp.lstat(real);
  const out = {
    path: real, name: path.basename(real) || '/', type: st.isDirectory() ? 'dir' : 'file', link: st.isSymbolicLink(),
    size: st.size, mtime: st.mtimeMs, atime: st.atimeMs, ctime: st.ctimeMs, birth: st.birthtimeMs,
    mode: (st.mode & 0o7777).toString(8), uid: st.uid, gid: st.gid
  };
  if (out.link) {
    try {
      out.target = await fsp.readlink(real);
      const t = await fsp.stat(real);
      out.type = t.isDirectory() ? 'dir' : 'file';
      out.size = t.size;
    } catch (e) { out.broken = true; }
  }
  res.json(out);
}));

app.get('/api/read', wrap(async (req, res) => {
  const real = await guard(req.query.path);
  const st = await fsp.stat(real);
  if (!st.isFile()) throw new HttpError(400, 'bukan file');
  if (st.size > MAX_READ) throw new HttpError(413, 'file terlalu besar (maks 5 MB)');
  const buf = await fsp.readFile(real);
  if (buf.subarray(0, 8000).includes(0)) throw new HttpError(415, 'bukan file teks');
  res.json({ path: real, name: path.basename(real), size: st.size, mtime: st.mtimeMs, mode: (st.mode & 0o7777).toString(8), content: buf.toString('utf8') });
}));

app.put('/api/write', wrap(async (req, res) => {
  const b = req.body || {};
  if (typeof b.content !== 'string') throw new HttpError(400, 'content harus string');
  const real = await guard(b.path);
  let mode = 0o644;
  const st = await lstatOrNull(real);
  if (st) {
    if (st.isDirectory()) throw new HttpError(400, 'ini folder');
    mode = st.mode & 0o7777;
  }
  const tmp = path.join(path.dirname(real), '.vpsacc-' + rand() + '.tmp');
  try {
    await fsp.writeFile(tmp, b.content);
    await fsp.chmod(tmp, mode);
    await fsp.rename(tmp, real);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
  res.json({ ok: true, path: real, size: Buffer.byteLength(b.content) });
}));

app.post('/api/upload', wrap(async (req, res) => {
  const dir = await guard(req.query.path);
  if (!(await fsp.stat(dir)).isDirectory()) throw new HttpError(400, 'tujuan bukan folder');
  if (!(req.headers['content-type'] || '').startsWith('multipart/form-data')) throw new HttpError(400, 'harus multipart/form-data');
  const overwrite = req.query.overwrite === '1';
  const out = { ok: [], failed: [] };
  const jobs = [];
  let finished = false;
  const bb = Busboy({ headers: req.headers, defParamCharset: 'utf8' });
  bb.on('file', (field, stream, info) => {
    const name = path.basename(String(info.filename || '').replace(/\\/g, '/'));
    if (!validName(name)) { out.failed.push({ path: String(info.filename), error: 'nama file tidak valid' }); stream.resume(); return; }
    const target = path.join(dir, name);
    let cur = null;
    try { cur = fs.lstatSync(target); } catch (e) { /* belum ada */ }
    if (cur && (!overwrite || cur.isDirectory())) {
      out.failed.push({ path: name, error: cur.isDirectory() ? 'ada folder bernama sama' : 'sudah ada' });
      stream.resume();
      return;
    }
    const tmp = path.join(dir, '.vpsacc-' + rand() + '.tmp');
    jobs.push(
      pipeline(stream, fs.createWriteStream(tmp, { mode: 0o644 }))
        .then(() => fsp.rename(tmp, target))
        .then(() => { out.ok.push(name); })
        .catch(async e => {
          await fsp.rm(tmp, { force: true });
          out.failed.push({ path: name, error: describeErr(e).msg });
        })
    );
  });
  bb.on('error', async () => {
    if (finished) return;
    finished = true;
    await Promise.allSettled(jobs);
    if (!res.headersSent) res.status(400).json({ error: 'upload gagal atau terputus' });
  });
  bb.on('close', async () => {
    if (finished) return;
    finished = true;
    await Promise.allSettled(jobs);
    res.json(batchRes(out));
  });
  req.pipe(bb);
}));

app.get('/api/download', wrap(async (req, res) => {
  const real = await guard(req.query.path);
  if (!(await fsp.stat(real)).isFile()) throw new HttpError(400, 'bukan file, zip dulu kalau folder');
  res.download(real, path.basename(real), { dotfiles: 'allow' });
}));

app.post('/api/ticket', wrap(async (req, res) => {
  const b = req.body || {};
  const real = await guard(b.path);
  if (!(await fsp.stat(real)).isFile()) throw new HttpError(400, 'bukan file');
  const id = crypto.randomBytes(16).toString('hex');
  tickets.set(id, { real, inline: !!b.inline && MEDIA_RE.test(real), exp: Date.now() + TICKET_MS });
  res.json({ url: '/dl/' + id });
}));

app.post('/api/delete', wrap(async (req, res) => {
  const r = await eachItem(asList((req.body || {}).paths), async p => {
    const real = await guard(p, { follow: false, destructive: true });
    const st = await lstatOrNull(real);
    await fsp.rm(real, { recursive: true });
    // kalau symlink, cuma link-nya yang hilang, file aslinya masih ada
    if (!(st && st.isSymbolicLink())) dropPublicUnder(real);
  });
  res.json(batchRes(r));
}));

app.post('/api/rename', wrap(async (req, res) => {
  const b = req.body || {};
  const r = await eachItem(Array.isArray(b.items) ? b.items : [b], async it => {
    if (!it || !validName(it.newName)) throw new HttpError(400, 'nama baru tidak valid');
    const src = await guard(it.path, { follow: false, destructive: true });
    const dst = path.join(path.dirname(src), it.newName);
    if (dst === src) return src;
    await guard(dst, { follow: false });
    if (await exists(dst)) throw new HttpError(409, 'sudah ada');
    await fsp.rename(src, dst);
    return dst;
  });
  res.json(batchRes(r));
}));

app.post('/api/move', wrap(async (req, res) => {
  const b = req.body || {};
  const dest = await dirOf(b.to);
  const r = await eachItem(asList(b.from), async p => {
    const src = await guard(p, { follow: false, destructive: true });
    const target = path.join(dest, path.basename(src));
    if (target === src) throw new HttpError(409, 'sudah di folder ini');
    if (dest === src || dest.startsWith(src + '/')) throw new HttpError(400, 'tidak bisa dipindah ke dalam dirinya sendiri');
    const cur = await lstatOrNull(target);
    if (cur) {
      if (!b.overwrite) throw new HttpError(409, 'sudah ada di tujuan');
      if (cur.isDirectory()) throw new HttpError(409, 'folder bernama sama sudah ada di tujuan');
      await fsp.rm(target);
    }
    try {
      await fsp.rename(src, target);
    } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      await fsp.cp(src, target, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      await fsp.rm(src, { recursive: true });
    }
    return target;
  });
  res.json(batchRes(r));
}));

app.post('/api/copy', wrap(async (req, res) => {
  const b = req.body || {};
  const dest = await dirOf(b.to);
  const overwrite = !!b.overwrite;
  const r = await eachItem(asList(b.from), async p => {
    const src = await guard(p, { follow: false });
    if (dest === src || dest.startsWith(src + '/')) throw new HttpError(400, 'tidak bisa menyalin ke dalam dirinya sendiri');
    let name = path.basename(src);
    if (!overwrite && (await exists(path.join(dest, name)))) name = await freeName(dest, name, 'salinan');
    const target = path.join(dest, name);
    await fsp.cp(src, target, { recursive: true, force: overwrite, errorOnExist: false, verbatimSymlinks: true, preserveTimestamps: true, filter: s => !inBlock(s) });
    return target;
  });
  res.json(batchRes(r));
}));

app.post('/api/mkdir', wrap(async (req, res) => {
  const b = req.body || {};
  const r = await eachItem(asList(b.paths || b.path), async p => {
    const real = await guard(p);
    await fsp.mkdir(real, { recursive: true });
    return real;
  });
  res.json(batchRes(r));
}));

async function chmodTree(p, mode) {
  const st = await fsp.lstat(p);
  if (st.isSymbolicLink()) return;
  await fsp.chmod(p, mode);
  if (st.isDirectory()) {
    for (const n of await fsp.readdir(p)) {
      const c = path.join(p, n);
      if (!inBlock(c)) await chmodTree(c, mode);
    }
  }
}

app.post('/api/chmod', wrap(async (req, res) => {
  const b = req.body || {};
  if (!/^[0-7]{3,4}$/.test(String(b.mode))) throw new HttpError(400, 'mode harus octal, contoh 755');
  const mode = parseInt(b.mode, 8);
  const r = await eachItem(asList(b.paths || b.path), async p => {
    const real = await guard(p);
    if (b.recursive) await chmodTree(real, mode);
    else await fsp.chmod(real, mode);
    return real;
  });
  res.json(batchRes(r));
}));

async function addTree(archive, real, name, skip) {
  if (inBlock(real) || skip(real)) return;
  const st = await fsp.lstat(real);
  if (st.isSymbolicLink()) {
    archive.symlink(name, await fsp.readlink(real), st.mode & 0o7777);
  } else if (st.isDirectory()) {
    archive.append(null, { name: name + '/', mode: st.mode & 0o7777, date: st.mtime });
    for (const n of await fsp.readdir(real)) await addTree(archive, path.join(real, n), name + '/' + n, skip);
  } else if (st.isFile()) {
    archive.file(real, { name, stats: st });
  }
}

app.post('/api/zip', wrap(async (req, res) => {
  const b = req.body || {};
  const srcs = [];
  for (const p of asList(b.paths)) srcs.push(await guard(p, { follow: false }));
  const names = srcs.map(s => path.basename(s));
  if (new Set(names).size !== names.length) throw new HttpError(400, 'ada nama item yang kembar');
  let outIn = b.out ? String(b.out) : path.join(path.dirname(srcs[0]), (srcs.length === 1 ? names[0] : 'arsip') + '.zip');
  if (!/\.zip$/i.test(outIn)) outIn += '.zip';
  let out = await guard(outIn, { follow: false });
  if (!(await fsp.stat(path.dirname(out))).isDirectory()) throw new HttpError(400, 'folder tujuan tidak ada');
  if (await exists(out)) {
    const ext = path.extname(out);
    const base = out.slice(0, out.length - ext.length);
    for (let i = 2; await exists(out); i++) out = base + ' (' + i + ')' + ext;
  }
  const tmp = path.join(path.dirname(out), '.vpsacc-' + rand() + '.tmp');
  const archive = archiver('zip', { zlib: { level: 6 } });
  const ws = fs.createWriteStream(tmp);
  const done = new Promise((ok, bad) => { ws.on('close', ok); ws.on('error', bad); archive.on('error', bad); });
  archive.on('warning', () => {});
  archive.pipe(ws);
  try {
    const skip = p => p === tmp || p === out;
    for (let i = 0; i < srcs.length; i++) await addTree(archive, srcs[i], names[i], skip);
    await archive.finalize();
    await done;
    await fsp.rename(tmp, out);
  } catch (e) {
    ws.destroy();
    await fsp.rm(tmp, { force: true });
    throw e;
  }
  res.json({ ok: true, path: out, size: (await fsp.stat(out)).size });
}));

app.post('/api/unzip', wrap(async (req, res) => {
  const b = req.body || {};
  const toDir = b.to ? await guard(b.to) : null;
  const sub = b.subfolder !== false;
  const r = await eachItem(asList(b.paths), async p => {
    const zip = await guard(p);
    if (!(await fsp.stat(zip)).isFile()) throw new HttpError(400, 'bukan file');
    const base = toDir || path.dirname(zip);
    const dest = await guard(sub ? path.join(base, path.basename(zip).replace(/\.zip$/i, '') || 'hasil') : base);
    if (sub && !b.overwrite && (await exists(dest))) throw new HttpError(409, 'folder tujuan sudah ada');
    await fsp.mkdir(dest, { recursive: true });
    try {
      await extract(zip, { dir: dest });
    } catch (e) {
      throw new HttpError(400, 'gagal ekstrak: ' + e.message);
    }
    return dest;
  });
  res.json(batchRes(r));
}));

app.get('/api/search', wrap(async (req, res) => {
  const base = await guard(req.query.path || SCOPE);
  const qRaw = String(req.query.q || '').trim();
  const q = qRaw.toLowerCase();
  if (!q) throw new HttpError(400, 'kata kunci kosong');
  const limit = Math.min(parseInt(req.query.limit, 10) || 200, 500);
  const depthLimit = req.query.depth === '1' ? 1 : 0;
  const typeFilter = String(req.query.type || 'all').toLowerCase();
  const skipDirs = new Set(['/proc', '/sys', '/dev', '/run']);
  const items = [];
  let visited = 0;
  let truncated = false;
  let aborted = false;
  res.on('close', () => { if (!res.writableFinished) aborted = true; });

  const isGlob = q.includes('*') || q.includes('?');
  let nameRe = null;
  if (isGlob) {
    const esc = qRaw.replace(/[.+^${}()|\[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    nameRe = new RegExp('^' + esc + '$', 'i');
  }

  const TYPE_RE = {
    image: /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i,
    video: /\.(mp4|webm|mov|m4v|mkv|avi)$/i,
    audio: /\.(mp3|wav|ogg|m4a|flac|aac)$/i,
    archive: /\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i,
    doc: /\.(pdf|txt|md|markdown|csv|tsv|xml|doc|docx|xls|xlsx|ppt|pptx|rtf|odt)$/i,
    code: /\.(js|mjs|cjs|ts|tsx|jsx|py|go|java|kt|c|h|cpp|rs|rb|pl|lua|cs|php|html?|s?css|json|ya?ml|toml|sh|bash|sql)$/i
  };

  function matchName(name) {
    if (q === '*') return true;
    if (nameRe) return nameRe.test(name);
    return name.toLowerCase().includes(q);
  }
  function matchType(name, isDir) {
    if (typeFilter === 'all') return true;
    if (typeFilter === 'dir') return isDir;
    if (isDir) return false;
    const re = TYPE_RE[typeFilter];
    return re ? re.test(name) : true;
  }

  async function walk(dir, depth) {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (truncated || aborted) return;
      const full = path.join(dir, e.name);
      if (inBlock(full)) continue;
      if (++visited > 300000) { truncated = true; return; }
      const isDir = e.isDirectory();
      if (matchName(e.name) && matchType(e.name, isDir)) {
        try {
          const st = await fsp.lstat(full);
          items.push({ path: full, name: e.name, dir, type: isDir ? 'dir' : 'file', size: st.size, mtime: st.mtimeMs });
        } catch (err) { /* hilang di tengah jalan */ }
        if (items.length >= limit) { truncated = true; return; }
      }
      if (isDir && !skipDirs.has(full) && (depthLimit === 0 || depth < depthLimit)) {
        await walk(full, depth + 1);
      }
    }
  }
  await walk(base, 0);
  res.json({ path: base, q: qRaw, count: items.length, truncated, items });
}));

// jalankan skrip .sh/.bash di pty (lewat 'script'), output diambil pakai long-poll
const jobs = new Map();
const MAX_BUF = 2 * 1024 * 1024;
const KEEP_BUF = Math.floor(MAX_BUF * 0.75);
const MAX_RUNNING = 4;
const shq = v => "'" + String(v).replace(/'/g, "'\\''") + "'";

function jobFlushSoon(job) {
  if (job.flushT) return;
  job.flushT = setTimeout(() => {
    job.flushT = null;
    for (const w of job.waiters.splice(0)) {
      clearTimeout(w.timer);
      if (!w.res.writableEnded) w.res.json(jobView(job, w.from));
    }
  }, 40);
}
function jobAppend(job, str) {
  if (!str) return;
  job.buf += str;
  if (job.buf.length > MAX_BUF) {
    const cut = job.buf.length - KEEP_BUF;
    job.buf = job.buf.slice(cut);
    job.base += cut;
  }
  jobFlushSoon(job);
}
function jobView(job, from) {
  const start = Math.max(from, job.base);
  return {
    data: job.buf.slice(start - job.base), next: job.base + job.buf.length, truncated: from < job.base,
    running: job.running, code: job.code, killed: job.killed, name: job.name, path: job.path
  };
}
function finishJob(job, code) {
  if (!job.running) return;
  job.running = false;
  job.code = code;
  job.ended = Date.now();
  try { fs.rmSync(job.pidfile, { force: true }); } catch (e) { /* abaikan */ }
  jobFlushSoon(job);
}
function pruneJobs() {
  const now = Date.now();
  for (const [id, j] of jobs) if (!j.running && now - j.ended > 30 * 60 * 1000) jobs.delete(id);
  const fin = [...jobs.values()].filter(j => !j.running).sort((a, b) => a.ended - b.ended);
  while (fin.length > 15) jobs.delete(fin.shift().id);
}
setInterval(pruneJobs, 5 * 60 * 1000).unref();

function startJob(real, cols) {
  if ([...jobs.values()].filter(j => j.running).length >= MAX_RUNNING) throw new HttpError(429, 'terlalu banyak skrip yang sedang jalan (maks ' + MAX_RUNNING + ')');
  let first = '';
  try {
    const fd = fs.openSync(real, 'r');
    const b = Buffer.alloc(120);
    const n = fs.readSync(fd, b, 0, 120, 0);
    fs.closeSync(fd);
    first = b.toString('utf8', 0, n).split('\n')[0];
  } catch (e) { /* tanpa shebang */ }
  const sh = /^#!.*\bsh\b/.test(first) && !/bash/.test(first) ? 'sh' : 'bash';
  const id = rand();
  const pidfile = path.join(os.tmpdir(), 'vpsacc-' + id + '.pid');
  const cmd = 'stty cols ' + cols + ' rows 30 2>/dev/null; echo $$ > ' + shq(pidfile) + '; exec ' + sh + ' ' + shq(real);
  const job = {
    id, name: path.basename(real), path: real, started: Date.now(), ended: 0, running: true, code: null, killed: false,
    buf: '', base: 0, waiters: [], flushT: null, pidfile, child: null
  };
  const env = Object.assign({}, process.env, { TERM: 'xterm-256color', COLUMNS: String(cols), LINES: '30', SHELL: '/bin/bash' });
  const child = spawn('script', ['-qfec', cmd, '/dev/null'], { cwd: path.dirname(real), env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  job.child = child;
  const dec = new StringDecoder('utf8');
  child.stdout.on('data', b => jobAppend(job, dec.write(b)));
  child.stderr.on('data', b => jobAppend(job, b.toString('utf8')));
  child.stdin.on('error', () => {});
  child.on('error', e => { jobAppend(job, '\r\n[gagal menjalankan: ' + e.message + ']\r\n'); finishJob(job, 127); });
  child.on('close', code => finishJob(job, code));
  jobs.set(id, job);
  pruneJobs();
  return job;
}

function killJob(job, force) {
  job.killed = true;
  let pid = 0;
  try { pid = parseInt(fs.readFileSync(job.pidfile, 'utf8'), 10); } catch (e) { /* belum ada */ }
  const sig = force ? 'SIGKILL' : 'SIGTERM';
  const tryKill = p => { try { process.kill(p, sig); return true; } catch (e) { return false; } };
  let ok = false;
  if (pid > 1) ok = tryKill(-pid);
  if (!ok && job.child && job.child.pid) ok = tryKill(-job.child.pid) || tryKill(job.child.pid);
  if (!force) setTimeout(() => { if (job.running) killJob(job, true); }, 4000).unref();
}
function killAll() {
  for (const j of jobs.values()) if (j.running) killJob(j, true);
  for (const session of terminalSessions.values()) {
    if (session.running) { try { session.pty.kill('SIGKILL'); } catch (e) { /* sudah berhenti */ } }
  }
}
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  killAll();
  if (copilotApi) {
    try { await Promise.race([copilotApi.stop(), new Promise(resolve => setTimeout(resolve, 2000))]); }
    catch (e) { console.error('[copilot] gagal menutup SDK', e); }
  }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

const jobOf = id => {
  const j = jobs.get(String(id));
  if (!j) throw new HttpError(404, 'proses tidak ditemukan atau sudah dihapus');
  return j;
};

app.post('/api/run', wrap(async (req, res) => {
  const b = req.body || {};
  const real = await guard(b.path);
  if (!/\.(sh|bash)$/i.test(real)) throw new HttpError(400, 'hanya file .sh atau .bash yang bisa dijalankan');
  if (!(await fsp.stat(real)).isFile()) throw new HttpError(400, 'bukan file');
  const job = startJob(real, Math.max(40, Math.min(200, parseInt(b.cols, 10) || 80)));
  res.json({ id: job.id, name: job.name, path: job.path, started: job.started });
}));

app.get('/api/run', (req, res) => {
  res.json({
    jobs: [...jobs.values()].sort((a, b) => b.started - a.started).map(j => ({
      id: j.id, name: j.name, path: j.path, started: j.started, running: j.running, code: j.code, killed: j.killed
    }))
  });
});

app.get('/api/run/:id', wrap(async (req, res) => {
  const job = jobOf(req.params.id);
  const from = Math.max(0, parseInt(req.query.from, 10) || 0);
  const wait = Math.min(parseInt(req.query.wait, 10) || 0, 25);
  const v = jobView(job, from);
  if (v.data.length || !job.running || !wait) return res.json(v);
  const w = { res, from, timer: null };
  const drop = () => { clearTimeout(w.timer); const i = job.waiters.indexOf(w); if (i >= 0) job.waiters.splice(i, 1); };
  w.timer = setTimeout(() => { drop(); if (!res.writableEnded) res.json(jobView(job, from)); }, wait * 1000);
  job.waiters.push(w);
  res.on('close', drop);
}));

app.post('/api/run/:id/input', wrap(async (req, res) => {
  const job = jobOf(req.params.id);
  const data = (req.body || {}).data;
  if (typeof data !== 'string' || data.length > 4096) throw new HttpError(400, 'data tidak valid');
  if (!job.running) throw new HttpError(409, 'proses sudah selesai');
  job.child.stdin.write(data);
  res.json({ ok: true });
}));

app.post('/api/run/:id/kill', wrap(async (req, res) => {
  const job = jobOf(req.params.id);
  if (!job.running) throw new HttpError(409, 'proses sudah selesai');
  killJob(job, !!(req.body || {}).force);
  res.json({ ok: true });
}));

// package manager (apt/dpkg): lihat + cari bisa di semua mode, pasang cuma di --scope=full
const { execFile } = require('child_process');
const PKG_NAME_RE = /^[a-z0-9][a-z0-9+.\-]*$/;
const PKG_RECOMMENDED = [
  { name: 'git', desc: 'Kontrol versi kode' },
  { name: 'curl', desc: 'Ambil/kirim data lewat HTTP dari terminal' },
  { name: 'wget', desc: 'Download file dari web' },
  { name: 'htop', desc: 'Pantau CPU dan RAM interaktif' },
  { name: 'tmux', desc: 'Sesi terminal yang tetap jalan walau putus' },
  { name: 'nano', desc: 'Editor teks simpel' },
  { name: 'vim', desc: 'Editor teks di terminal' },
  { name: 'python3', desc: 'Interpreter Python 3' },
  { name: 'python3-pip', desc: 'Pemasang library Python (pip)' },
  { name: 'build-essential', desc: 'Compiler gcc, g++, make' },
  { name: 'ffmpeg', desc: 'Olah video dan audio' },
  { name: 'imagemagick', desc: 'Olah gambar lewat command line' },
  { name: 'zip', desc: 'Buat arsip zip' },
  { name: 'unzip', desc: 'Ekstrak arsip zip' },
  { name: 'jq', desc: 'Olah JSON di terminal' },
  { name: 'ripgrep', desc: 'Cari teks di banyak file, super cepat' },
  { name: 'rsync', desc: 'Sinkron dan salin file' },
  { name: 'tree', desc: 'Tampilkan struktur folder' },
  { name: 'ncdu', desc: 'Cek pemakaian disk per folder' },
  { name: 'net-tools', desc: 'ifconfig, netstat, dan kawan-kawan' },
  { name: 'sqlite3', desc: 'Database SQLite via command line' },
  { name: 'nginx', desc: 'Web server dan reverse proxy' },
  { name: 'redis-server', desc: 'Database cache in-memory' },
  { name: 'ufw', desc: 'Firewall yang gampang diatur' },
  { name: 'fail2ban', desc: 'Blokir IP yang brute force login' },
  { name: 'certbot', desc: 'Sertifikat SSL gratis (Let\'s Encrypt)' },
  { name: 'bubblewrap', desc: 'Sandbox, dipakai terminal mode /root' }
];

const pkgJobs = new Map();
let pkgActive = null;

function runOut(cmd, args) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout: 20000, maxBuffer: 32 * 1024 * 1024, env: Object.assign({}, process.env, { LC_ALL: 'C' }) }, (err, stdout) => {
      resolve(String(stdout || ''));
    });
  });
}

// daftar package yang statusnya terpasang (ii)
async function pkgInstalled() {
  const out = await runOut('dpkg-query', ['-W', '-f', '${db:Status-Abbrev}\t${Package}\t${Version}\t${Installed-Size}\t${binary:Summary}\n']);
  const map = new Map();
  for (const line of out.split('\n')) {
    const f = line.split('\t');
    if (f.length < 5 || f[0].trim() !== 'ii') continue;
    map.set(f[1], { name: f[1], version: f[2], size: (parseInt(f[3], 10) || 0) * 1024, desc: f.slice(4).join(' ') });
  }
  return map;
}

async function pkgManualSet() {
  const out = await runOut('apt-mark', ['showmanual']);
  return new Set(out.split('\n').map(x => x.trim()).filter(Boolean));
}

function pkgJobInfo(j) {
  return j ? { id: j.id, kind: j.kind, name: j.name, status: j.status, code: j.code } : null;
}

// jalanin apt-get di background, log disimpan buat dipoll. cuma satu job dalam satu waktu
function startPkgJob(kind, name, args) {
  if (pkgActive && pkgActive.status === 'running') return null;
  const j = { id: crypto.randomBytes(6).toString('hex'), kind, name, status: 'running', code: null, log: '$ apt-get ' + args.join(' ') + '\n' };
  pkgJobs.set(j.id, j);
  for (const id of [...pkgJobs.keys()].slice(0, -5)) pkgJobs.delete(id);
  pkgActive = j;
  const add = d => { if (j.log.length < 300000) j.log += d.toString('utf8'); };
  const p = spawn('apt-get', args, {
    env: Object.assign({}, process.env, { DEBIAN_FRONTEND: 'noninteractive', LC_ALL: 'C' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  p.stdout.on('data', add);
  p.stderr.on('data', add);
  p.on('error', e => { add('\n[gagal jalanin apt-get: ' + e.message + ']\n'); j.status = 'failed'; j.code = -1; });
  p.on('close', code => {
    j.code = code;
    if (j.status === 'running') j.status = code === 0 ? 'done' : 'failed';
  });
  return j;
}

function pkgGate(res) {
  if (SCOPE === '/') return true;
  res.status(403).json({ error: 'pasang package dimatikan di mode /root, butuh --scope=full' });
  return false;
}

app.get('/api/pkg/overview', wrap(async (req, res) => {
  const [inst, manual] = await Promise.all([pkgInstalled(), pkgManualSet()]);
  const packages = [...inst.values()]
    .map(x => Object.assign({}, x, { manual: manual.has(x.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  // rekomendasi yang sudah terpasang otomatis pindah ke daftar terpasang
  const recommended = PKG_RECOMMENDED.filter(r => !inst.has(r.name));
  res.json({ full: SCOPE === '/', packages, recommended, job: pkgJobInfo(pkgActive) });
}));

app.get('/api/pkg/search', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  if (!/^[a-z0-9][a-z0-9+._ \-]{0,59}$/.test(q) || words.some(w => w[0] === '-')) {
    return res.status(400).json({ error: 'kata kunci tidak valid' });
  }
  const pats = words.map(w => w.replace(/[.+]/g, '\\$&'));
  const [out, inst] = await Promise.all([runOut('apt-cache', ['search', '--names-only'].concat(pats)), pkgInstalled()]);
  const rows = [];
  for (const line of out.split('\n')) {
    const i = line.indexOf(' - ');
    if (i < 1) continue;
    const name = line.slice(0, i);
    if (inst.has(name)) continue;
    rows.push({ name, desc: line.slice(i + 3) });
  }
  const w0 = words[0];
  const rank = r => (r.name === q ? 0 : r.name.startsWith(w0) ? 1 : r.name.includes(w0) ? 2 : 3);
  rows.sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name));
  res.json({ q, total: rows.length, results: rows.slice(0, 60) });
}));

app.post('/api/pkg/install', wrap(async (req, res) => {
  if (!pkgGate(res)) return;
  const name = String((req.body || {}).name || '').trim().toLowerCase();
  if (!PKG_NAME_RE.test(name) || name.endsWith('-')) return res.status(400).json({ error: 'nama package tidak valid' });
  const j = startPkgJob('install', name, ['install', '-y', '--no-remove', '-o', 'Dpkg::Options::=--force-confold', name]);
  if (!j) return res.status(409).json({ error: 'masih ada proses package yang jalan' });
  res.json({ job: pkgJobInfo(j) });
}));

app.post('/api/pkg/update', wrap(async (req, res) => {
  if (!pkgGate(res)) return;
  const j = startPkgJob('update', '', ['update']);
  if (!j) return res.status(409).json({ error: 'masih ada proses package yang jalan' });
  res.json({ job: pkgJobInfo(j) });
}));

app.get('/api/pkg/job/:id', wrap(async (req, res) => {
  const j = pkgJobs.get(String(req.params.id));
  if (!j) return res.status(404).json({ error: 'job tidak ditemukan' });
  const from = Math.max(0, parseInt(req.query.from, 10) || 0);
  res.json({ status: j.status, code: j.code, log: j.log.slice(from), next: j.log.length });
}));

copilotApi = createCopilotApi(app, {
  wrap, HttpError, guard, scope: SCOPE, block: BLOCK, validName, dropPublicUnder
});

app.use('/api', (req, res) => res.status(404).json({ error: 'endpoint tidak ada' }));

app.use((err, req, res, next) => {
  const d = describeErr(err);
  if (d.status >= 500) console.error('[error]', req.method, req.url, err);
  if (res.headersSent) return next(err);
  res.status(d.status).json({ error: d.msg });
});

const server = app.listen(PORT, HOST, () => {
  console.log(os.hostname() + ' panel jalan di ' + HOST + ':' + PORT + ' | scope: ' + SCOPE + ' | dilindungi: ' + BLOCK);
});

// WebSocket + PTY untuk terminal interaktif xterm.js.
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false });
function sendWs(ws, payload) {
  if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 4 * 1024 * 1024) ws.send(JSON.stringify(payload));
}
function startInteractiveTerminal(ws, cols, rows) {
  const id = crypto.randomBytes(9).toString('hex');
  const shell = '/bin/bash';
  // env bersih: jangan warisin flag bashrc dari proses panel (mis. DEBIAN_DASHBOARD_LOADED)
  const env = {
    PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: process.env.LANG || 'C.UTF-8',
    LC_ALL: process.env.LC_ALL || process.env.LANG || 'C.UTF-8',
    SHELL: shell,
    HOME: '/root',
    USER: 'root',
    LOGNAME: 'root',
    COLUMNS: String(cols),
    LINES: String(rows),
    TMPDIR: '/tmp',
    FORCE_COLOR: '1',
    CLICOLOR: '1',
    CLICOLOR_FORCE: '1'
  };
  // bawa path node biar command node/npm tetap ada
  if (process.env.PATH) env.PATH = process.env.PATH;
  let command = shell;
  // login + interactive biar .profile -> .bashrc (dashboard + PS1 warna) ke-load
  let args = ['--login', '-i'];
  let cwd = SCOPE === '/' ? '/' : '/root';
  if (SCOPE !== '/') {
    env.TMPDIR = '/tmp';
    command = 'bwrap';
    args = [
      '--die-with-parent',
      '--ro-bind', '/', '/',
      '--bind', '/root', '/root',
      '--dev', '/dev',
      '--proc', '/proc',
      '--ro-bind', '/sys', '/sys',
      '--tmpfs', '/tmp',
      '--cap-drop', 'ALL',
      '--chdir', '/root',
      '--', shell, '--login', '-i'
    ];
  }
  const proc = pty.spawn(command, args, { name: 'xterm-256color', cols, rows, cwd, env, encoding: 'utf8' });
  const session = { id, pid: proc.pid, started: Date.now(), running: true, pty: proc, ws };
  terminalSessions.set(id, session);
  sendWs(ws, { type: 'ready', id, pid: proc.pid, scope: SCOPE, shell, sandbox: SCOPE !== '/' });
  proc.onData(data => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount >= 4 * 1024 * 1024) { ws.close(1013, 'terminal output terlalu cepat'); return; }
    sendWs(ws, { type: 'data', data });
  });
  proc.onExit(event => {
    session.running = false;
    session.exitCode = event.exitCode;
    session.signal = event.signal;
    if (terminalSessions.get(id) === session) terminalSessions.delete(id);
    sendWs(ws, { type: 'exit', code: event.exitCode, signal: event.signal });
    if (ws.readyState === WebSocket.OPEN) ws.close(1000, 'shell selesai');
  });
  return session;
}

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { socket.destroy(); return; }
  if (url.pathname !== '/ws/terminal') { socket.destroy(); return; }
  const origin = req.headers.origin || '';
  let originOk = true;
  try {
    if (origin) originOk = new URL(origin).host === req.headers.host;
  } catch (e) { originOk = !origin; }
  const ticketId = url.searchParams.get('ticket') || '';
  const ticket = websocketTickets.get(ticketId);
  websocketTickets.delete(ticketId);
  const ip = normIp(req.socket.remoteAddress);
  const ticketOk = !!(ticket && ticket.exp >= Date.now());
  // ip cuma warning, jangan blok keras (proxy/cdn/ipv4-mapped bisa beda)
  if (!ticketOk) {
    console.log('[ws] tolak ticket invalid', { ticketId: ticketId.slice(0, 8), ip, origin });
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }
  if (origin && !originOk) {
    console.log('[ws] origin beda host, tetap lanjut karena ticket valid', { origin, host: req.headers.host });
  }
  if (terminalSessions.size >= MAX_TERMINALS) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }
  const initCols = Math.max(20, Math.min(300, parseInt(url.searchParams.get('cols'), 10) || 80));
  const initRows = Math.max(8, Math.min(120, parseInt(url.searchParams.get('rows'), 10) || 24));
  wss.handleUpgrade(req, socket, head, ws => {
    ws._initCols = initCols;
    ws._initRows = initRows;
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => { try { ws.terminate(); } catch (e) { /* sudah ditutup */ } });
  let session = null;
  try { session = startInteractiveTerminal(ws, ws._initCols || 80, ws._initRows || 24); }
  catch (e) {
    console.error('[ws] gagal PTY', e);
    const msg = SCOPE !== '/' && (e.code === 'ENOENT' || /bwrap|bubblewrap/i.test(String(e.message)))
      ? 'mode /root membutuhkan bubblewrap (bwrap) terpasang di VPS'
      : 'gagal membuat PTY: ' + (e.message || e);
    sendWs(ws, { type: 'error', message: msg });
    try { ws.close(1011, 'gagal membuat terminal'); } catch (e2) {}
    return;
  }
  ws.on('message', (raw, isBinary) => {
    if (!session || !session.running || isBinary) return;
    let msg;
    try { msg = JSON.parse(raw.toString('utf8')); } catch (e) { return; }
    if (msg.type === 'input') {
      if (typeof msg.data !== 'string' || msg.data.length > 8192) return;
      try { session.pty.write(msg.data); } catch (e) { /* session sudah berakhir */ }
    } else if (msg.type === 'resize') {
      const cols = Math.max(2, Math.min(300, Number(msg.cols) || 80));
      const rows = Math.max(2, Math.min(120, Number(msg.rows) || 24));
      try { session.pty.resize(cols, rows); } catch (e) { /* session sudah berakhir */ }
    }
  });
  ws.on('close', () => {
    if (session && session.running) {
      try { session.pty.kill('SIGHUP'); } catch (e) { /* session sudah berakhir */ }
      session.running = false;
      terminalSessions.delete(session.id);
    }
  });
});

// heartbeat membersihkan PTY yang koneksi browser-nya hilang tanpa close frame.
const wsHeartbeat = setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) { client.terminate(); continue; }
    client.isAlive = false;
    try { client.ping(); } catch (e) { client.terminate(); }
  }
}, 30000);
wsHeartbeat.unref();

server.requestTimeout = 0;
server.headersTimeout = 60000;
