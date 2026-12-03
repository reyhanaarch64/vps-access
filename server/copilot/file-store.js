'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const extractZip = require('extract-zip');

const IMAGE_LIMIT = 6;
const VIDEO_LIMIT = 2;
const MAX_EXTRACT_FILES = 10000;
const MAX_EXTRACT_BYTES = 2 * 1024 * 1024 * 1024;
const ID_PATTERN = /^[a-f0-9]{32}$/;
const MIME_BY_EXTENSION = new Map([
  ['.png', ['images', 'image/png']],
  ['.jpg', ['images', 'image/jpeg']],
  ['.jpeg', ['images', 'image/jpeg']],
  ['.gif', ['images', 'image/gif']],
  ['.webp', ['images', 'image/webp']],
  ['.mp4', ['videos', 'video/mp4']],
  ['.m4v', ['videos', 'video/mp4']],
  ['.mov', ['videos', 'video/quicktime']],
  ['.webm', ['videos', 'video/webm']],
  ['.ogv', ['videos', 'video/ogg']],
  ['.txt', ['text', 'text/plain']],
  ['.md', ['text', 'text/markdown']],
  ['.markdown', ['text', 'text/markdown']],
  ['.csv', ['text', 'text/csv']],
  ['.tsv', ['text', 'text/tab-separated-values']],
  ['.json', ['text', 'application/json']],
  ['.yaml', ['text', 'application/yaml']],
  ['.yml', ['text', 'application/yaml']],
  ['.xml', ['text', 'application/xml']],
  ['.html', ['text', 'text/html']],
  ['.htm', ['text', 'text/html']],
  ['.css', ['text', 'text/css']],
  ['.js', ['text', 'text/javascript']],
  ['.mjs', ['text', 'text/javascript']],
  ['.cjs', ['text', 'text/javascript']],
  ['.ts', ['text', 'text/typescript']],
  ['.tsx', ['text', 'text/typescript']],
  ['.jsx', ['text', 'text/javascript']],
  ['.py', ['text', 'text/x-python']],
  ['.go', ['text', 'text/x-go']],
  ['.java', ['text', 'text/x-java']],
  ['.kt', ['text', 'text/x-kotlin']],
  ['.kts', ['text', 'text/x-kotlin']],
  ['.rs', ['text', 'text/x-rust']],
  ['.c', ['text', 'text/x-c']],
  ['.h', ['text', 'text/x-c']],
  ['.cc', ['text', 'text/x-c++']],
  ['.cpp', ['text', 'text/x-c++']],
  ['.hpp', ['text', 'text/x-c++']],
  ['.cs', ['text', 'text/x-csharp']],
  ['.php', ['text', 'text/x-php']],
  ['.rb', ['text', 'text/x-ruby']],
  ['.sh', ['text', 'text/x-shellscript']],
  ['.bash', ['text', 'text/x-shellscript']],
  ['.sql', ['text', 'application/sql']],
  ['.toml', ['text', 'application/toml']],
  ['.ini', ['text', 'text/plain']],
  ['.conf', ['text', 'text/plain']],
  ['.log', ['text', 'text/plain']],
  ['.diff', ['text', 'text/x-diff']],
  ['.patch', ['text', 'text/x-diff']],
  ['.pdf', ['documents', 'application/pdf']],
  ['.doc', ['documents', 'application/msword']],
  ['.docx', ['documents', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
  ['.xls', ['documents', 'application/vnd.ms-excel']],
  ['.xlsx', ['documents', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']],
  ['.ppt', ['documents', 'application/vnd.ms-powerpoint']],
  ['.pptx', ['documents', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']],
  ['.odt', ['documents', 'application/vnd.oasis.opendocument.text']],
  ['.ods', ['documents', 'application/vnd.oasis.opendocument.spreadsheet']],
  ['.odp', ['documents', 'application/vnd.oasis.opendocument.presentation']],
  ['.rtf', ['documents', 'application/rtf']],
  ['.zip', ['archives', 'application/zip']]
]);
const CATEGORY_DIRS = ['images', 'videos', 'text', 'documents', 'archives'];

function typeForName(name) {
  const basename = path.basename(String(name || ''));
  const extension = path.extname(basename).toLowerCase();
  return MIME_BY_EXTENSION.get(extension) ||
    (basename.startsWith('.') && basename.length > 1 ? ['text', 'text/plain'] : null);
}

function detectType(name, header) {
  const extension = path.extname(name).toLowerCase();
  const type = typeForName(name);
  if (!type) throw new Error('jenis file tidak didukung');

  const startsWith = (...bytes) => bytes.every((byte, index) => header[index] === byte);
  if (type[0] === 'images') {
    const valid = extension === '.png' ? startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
      : extension === '.jpg' || extension === '.jpeg' ? startsWith(0xff, 0xd8, 0xff)
        : extension === '.gif' ? header.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/)
          : extension === '.webp' ? header.subarray(0, 4).toString('ascii') === 'RIFF' &&
            header.subarray(8, 12).toString('ascii') === 'WEBP'
            : false;
    if (!valid) throw new Error('isi file tidak cocok dengan format gambar');
  } else if (type[0] === 'videos') {
    const valid = extension === '.webm' ? startsWith(0x1a, 0x45, 0xdf, 0xa3)
      : extension === '.ogv' ? header.subarray(0, 4).toString('ascii') === 'OggS'
        : header.subarray(4, 8).toString('ascii') === 'ftyp';
    if (!valid) throw new Error('isi file tidak cocok dengan format video');
  } else if (type[0] === 'archives') {
    if (!startsWith(0x50, 0x4b, 0x03, 0x04) &&
        !startsWith(0x50, 0x4b, 0x05, 0x06) &&
        !startsWith(0x50, 0x4b, 0x07, 0x08)) {
      throw new Error('isi file bukan arsip ZIP yang valid');
    }
  } else if (type[0] === 'documents' && extension === '.pdf') {
    if (header.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('isi file tidak cocok dengan format PDF');
    }
  } else if (type[0] === 'documents') {
    const officeZip = ['.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp'].includes(extension);
    const legacyOffice = ['.doc', '.xls', '.ppt'].includes(extension);
    const oleSignature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if (officeZip && !startsWith(0x50, 0x4b, 0x03, 0x04) &&
        !startsWith(0x50, 0x4b, 0x05, 0x06) &&
        !startsWith(0x50, 0x4b, 0x07, 0x08)) {
      throw new Error('isi file tidak cocok dengan format dokumen');
    }
    if (legacyOffice && !startsWith(...oleSignature)) {
      throw new Error('isi file tidak cocok dengan format dokumen');
    }
    if (extension === '.rtf' && header.subarray(0, 5).toString('ascii') !== '{\\rtf') {
      throw new Error('isi file tidak cocok dengan format RTF');
    }
  }
  return { category: type[0], mimeType: type[1], extension };
}

function getFileType(name) {
  const type = typeForName(name);
  return type ? { category: type[0], mimeType: type[1] } : null;
}

async function validateTextFile(filePath) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for await (const chunk of fs.createReadStream(filePath)) {
      if (chunk.includes(0)) throw new Error('file binary tidak didukung');
      decoder.decode(chunk, { stream: true });
    }
    decoder.decode();
  } catch (error) {
    if (error.message === 'file binary tidak didukung') throw error;
    throw new Error('file teks harus berupa UTF-8 yang valid');
  }
}

function createCopilotFileStore({ rootDir, fsp: fileSystem = fsp, path: pathModule = path, guard, scope }) {
  if (typeof rootDir !== 'string' || !pathModule.isAbsolute(rootDir)) {
    throw new Error('folder penyimpanan file Copilot harus berupa path absolut');
  }
  const folders = Object.fromEntries(CATEGORY_DIRS.map(category => [
    category, pathModule.join(rootDir, category)
  ]));
  const manifestPath = pathModule.join(rootDir, 'manifest.json');
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(rootDir, 0o700);
  for (const directory of Object.values(folders)) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
  }

  let entries = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (Array.isArray(parsed)) entries = parsed.filter(entry =>
      entry && ID_PATTERN.test(entry.id) && CATEGORY_DIRS.includes(entry.category) &&
      typeof entry.originalName === 'string' && typeof entry.chatId === 'string'
    );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let lock = Promise.resolve();

  const withLock = callback => {
    const current = lock.catch(() => {}).then(callback);
    lock = current;
    return current;
  };
  const filePath = entry => pathModule.join(folders[entry.category], entry.id + entry.extension);
  const publicEntry = entry => ({
    id: entry.id,
    chatId: entry.chatId,
    originalName: entry.originalName,
    category: entry.category,
    mimeType: entry.mimeType,
    size: entry.size,
    uploadedAt: entry.uploadedAt,
    available: entry.available === true
  });

  async function saveEntries(nextEntries) {
    const temp = manifestPath + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    try {
      await fileSystem.writeFile(temp, JSON.stringify(nextEntries), { mode: 0o600, flag: 'wx' });
      await fileSystem.rename(temp, manifestPath);
      await fileSystem.chmod(manifestPath, 0o600);
    } catch (error) {
      await fileSystem.rm(temp, { force: true }).catch(cleanupError => {
        if (cleanupError.code !== 'ENOENT') console.error('[copilot] gagal membersihkan manifest sementara', cleanupError);
      });
      throw error;
    }
  }

  async function add(chatId, originalName, inputStream) {
    if (typeof chatId !== 'string' || !/^[a-f0-9]{24}$/.test(chatId)) {
      throw new Error('id chat untuk file tidak valid');
    }
    const basename = pathModule.basename(String(originalName || '').replace(/\\/g, '/'));
    if (!basename || basename === '.' || basename === '..' || basename.length > 255 || basename.includes('\0')) {
      throw new Error('nama file tidak valid');
    }
    const id = crypto.randomBytes(16).toString('hex');
    const tempPath = pathModule.join(rootDir, '.' + id + '.upload');
    try {
      await pipeline(inputStream, fs.createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }));
      const handle = await fileSystem.open(tempPath, 'r');
      let header;
      try {
        const buffer = Buffer.alloc(8192);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        header = buffer.subarray(0, bytesRead);
      } finally { await handle.close(); }
      const { category, mimeType, extension } = detectType(basename, header);
      if (category === 'text') await validateTextFile(tempPath);
      const stat = await fileSystem.stat(tempPath);
      const entry = {
        id, chatId, originalName: basename, category, mimeType, extension,
        size: stat.size, uploadedAt: Date.now(), available: true
      };

      return await withLock(async () => {
        const target = filePath(entry);
        await fileSystem.rename(tempPath, target);
        const previous = entries;
        const next = entries.map(item => ({ ...item }));
        next.push(entry);
        const limit = category === 'images' ? IMAGE_LIMIT : category === 'videos' ? VIDEO_LIMIT : Infinity;
        const active = next.filter(item => item.category === category && item.available);
        const evicted = Number.isFinite(limit) && active.length > limit
          ? active.sort((a, b) => a.uploadedAt - b.uploadedAt).slice(0, active.length - limit)
          : [];
        for (const old of evicted) old.available = false;
        try { await saveEntries(next); }
        catch (error) {
          entries = previous;
          await fileSystem.rm(target, { force: true }).catch(cleanupError => {
            if (cleanupError.code !== 'ENOENT') console.error('[copilot] gagal membersihkan file upload', cleanupError);
          });
          throw error;
        }
        entries = next;
        for (const old of evicted) {
          await fileSystem.rm(filePath(old), { force: true }).catch(error => {
            if (error.code !== 'ENOENT') console.error('[copilot] gagal menghapus file yang kedaluwarsa', error);
          });
        }
        return publicEntry(entry);
      });
    } catch (error) {
      await fileSystem.rm(tempPath, { force: true }).catch(cleanupError => {
        if (cleanupError.code !== 'ENOENT') console.error('[copilot] gagal membersihkan upload sementara', cleanupError);
      });
      throw error;
    }
  }

  function get(id) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null;
    const entry = entries.find(item => item.id === id);
    return entry ? publicEntry(entry) : null;
  }

  async function getPath(id) {
    const entry = typeof id === 'string' && ID_PATTERN.test(id)
      ? entries.find(item => item.id === id)
      : null;
    if (!entry || !entry.available) return null;
    const target = filePath(entry);
    const stat = await fileSystem.stat(target).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat || !stat.isFile()) {
      await withLock(async () => {
        const current = entries.find(item => item.id === id);
        if (!current || !current.available) return;
        const next = entries.map(item => item.id === id ? { ...item, available: false } : item);
        await saveEntries(next);
        entries = next;
      });
      return null;
    }
    return { ...publicEntry(entry), path: target };
  }

  async function list({ chatId, category, offset = 0, limit = 100 } = {}) {
    const matches = entries
      .filter(entry => (!chatId || entry.chatId === chatId) && (!category || entry.category === category))
      .sort((a, b) => b.uploadedAt - a.uploadedAt);
    const start = Number.isInteger(offset) && offset > 0 ? Math.min(offset, matches.length) : 0;
    const pageSize = Number.isInteger(limit) ? Math.max(1, Math.min(500, limit)) : 100;
    const page = matches.slice(start, start + pageSize);
    await Promise.all(page.filter(entry => entry.available).map(entry => getPath(entry.id)));
    const files = page.map(entry => publicEntry(entries.find(current => current.id === entry.id) || entry));
    const nextOffset = start + files.length;
    return {
      files, total: matches.length, offset: start,
      nextOffset: nextOffset < matches.length ? nextOffset : null
    };
  }

  async function remove(id) {
    return withLock(async () => {
      const entry = typeof id === 'string' && ID_PATTERN.test(id)
        ? entries.find(item => item.id === id && item.available)
        : null;
      if (!entry) throw new Error('file tidak ditemukan atau sudah dihapus');
      const next = entries.map(item => item.id === id ? { ...item, available: false } : item);
      await saveEntries(next);
      entries = next;
      await fileSystem.rm(filePath(entry), { force: true });
      return JSON.stringify({ ok: true, id });
    });
  }

  async function readText(id) {
    const entry = typeof id === 'string' && ID_PATTERN.test(id)
      ? entries.find(item => item.id === id && item.category === 'text' && item.available)
      : null;
    if (!entry) throw new Error('file teks tidak ditemukan');
    const resolved = await getPath(id);
    if (!resolved) throw new Error('file teks tidak ditemukan atau sudah dihapus');
    const target = resolved.path;
    const maxLength = 100000;
    const handle = await fileSystem.open(target, 'r');
    let text;
    let bytesRead;
    try {
      const buffer = Buffer.alloc(maxLength + 4);
      ({ bytesRead } = await handle.read(buffer, 0, buffer.length, 0));
      const prefix = buffer.subarray(0, bytesRead);
      if (prefix.includes(0)) throw new Error('file bukan teks UTF-8 yang valid');
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(prefix, { stream: true }); }
      catch { throw new Error('file teks bukan UTF-8 yang valid'); }
    } finally { await handle.close(); }
    return JSON.stringify({
      id, name: entry.originalName, content: text.slice(0, maxLength),
      truncated: text.length > maxLength || entry.size > bytesRead
    });
  }

  async function extractArchive(id, destination) {
    const entry = typeof id === 'string' && ID_PATTERN.test(id)
      ? entries.find(item => item.id === id && item.category === 'archives' && item.available)
      : null;
    if (!entry) throw new Error('arsip ZIP tidak ditemukan');
    if (typeof guard !== 'function') throw new Error('filesystem scope untuk ekstraksi belum tersedia');
    const requested = typeof destination === 'string' && destination.trim() ? destination : scope;
    const targetDir = await guard(requested);
    const targetStat = await fileSystem.stat(targetDir);
    if (!targetStat.isDirectory()) throw new Error('tujuan ekstraksi bukan folder');

    const staging = pathModule.join(rootDir, '.extract-' + crypto.randomBytes(12).toString('hex'));
    await fileSystem.mkdir(staging, { mode: 0o700 });
    let fileCount = 0;
    let totalBytes = 0;
    const rejects = [];
    const archiveEntries = new Set();
    try {
      await extractZip(filePath(entry), {
        dir: staging,
        onEntry(zipEntry) {
          const name = String(zipEntry.fileName || '').replace(/\\/g, '/');
          const parts = name.split('/');
          const mode = (zipEntry.externalFileAttributes >> 16) & 0xF000;
          if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name) ||
              parts.some(part => part === '..' || part === '.') || name.includes('\0')) {
            throw new Error('arsip berisi path yang tidak aman');
          }
          if (archiveEntries.has(name)) throw new Error('arsip berisi nama entri duplikat');
          archiveEntries.add(name);
          if (mode === 0xA000) throw new Error('arsip berisi symbolic link yang tidak didukung');
          if (!name.endsWith('/')) {
            fileCount++;
            totalBytes += zipEntry.uncompressedSize || 0;
            if (fileCount > MAX_EXTRACT_FILES || totalBytes > MAX_EXTRACT_BYTES) {
              throw new Error('isi ZIP melewati batas aman ekstraksi (10.000 file / 2 GiB)');
            }
          }
        }
      });

      const createdFiles = [];
      const createdDirs = [];
      const uniqueTarget = async (directory, name) => {
        const extension = pathModule.extname(name);
        const stem = name.slice(0, name.length - extension.length);
        let candidate = pathModule.join(directory, name);
        let suffix = 2;
        while (true) {
          try { await fileSystem.lstat(candidate); }
          catch (error) {
            if (error.code === 'ENOENT') return candidate;
            throw error;
          }
          candidate = pathModule.join(directory, stem + ' (' + suffix++ + ')' + extension);
        }
      };
      const merge = async (source, target) => {
        for (const child of await fileSystem.readdir(source, { withFileTypes: true })) {
          const sourcePath = pathModule.join(source, child.name);
          let outputPath = pathModule.join(target, child.name);
          const sourceStat = await fileSystem.lstat(sourcePath);
          if (sourceStat.isSymbolicLink()) throw new Error('arsip berisi symbolic link yang tidak didukung');
          if (sourceStat.isDirectory()) {
            let existing = null;
            try { existing = await fileSystem.lstat(outputPath); }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
            if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) {
              outputPath = await uniqueTarget(target, child.name);
            }
            const checked = await guard(outputPath, { follow: false });
            let existed = false;
            try { existed = (await fileSystem.lstat(checked)).isDirectory(); }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
            await fileSystem.mkdir(checked, { recursive: true });
            if (!existed) createdDirs.push(checked);
            await merge(sourcePath, checked);
          } else {
            outputPath = await uniqueTarget(target, child.name);
            const checked = await guard(outputPath, { follow: false });
            await fileSystem.copyFile(sourcePath, checked, fs.constants.COPYFILE_EXCL);
            createdFiles.push(checked);
            rejects.push(pathModule.relative(targetDir, checked));
          }
        }
      };
      try {
        await merge(staging, targetDir);
      } catch (error) {
        for (const created of createdFiles.reverse()) {
          await fileSystem.rm(created, { force: true }).catch(cleanupError => {
            if (cleanupError.code !== 'ENOENT') console.error('[copilot] gagal rollback hasil ekstraksi', cleanupError);
          });
        }
        for (const created of createdDirs.reverse()) {
          await fileSystem.rmdir(created).catch(cleanupError => {
            if (!['ENOENT', 'ENOTEMPTY'].includes(cleanupError.code)) console.error('[copilot] gagal rollback folder ekstraksi', cleanupError);
          });
        }
        throw error;
      }
      return JSON.stringify({
        ok: true, archive: entry.originalName, destination: targetDir,
        extractedFiles: createdFiles.length, paths: rejects.slice(0, 100),
        pathsTruncated: rejects.length > 100
      });
    } finally {
      await fileSystem.rm(staging, { recursive: true, force: true }).catch(error => {
        if (error.code !== 'ENOENT') console.error('[copilot] gagal membersihkan folder ekstraksi sementara', error);
      });
    }
  }

  return { add, get, getPath, list, remove, readText, extractArchive, getFileType };
}

module.exports = {
  createCopilotFileStore,
  detectType,
  IMAGE_LIMIT,
  VIDEO_LIMIT,
  MAX_EXTRACT_FILES,
  MAX_EXTRACT_BYTES
};
