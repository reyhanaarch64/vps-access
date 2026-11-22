'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

const MAX_MEMORY_BYTES = 5 * 1024 * 1024;
const MAX_MEMORY_RECORDS = 2000;

function createCopilotMemory({ rootDir, maxBytes = MAX_MEMORY_BYTES, maxRecords = MAX_MEMORY_RECORDS }) {
  if (typeof rootDir !== 'string' || !path.isAbsolute(rootDir)) {
    throw new Error('folder memori Copilot harus berupa path absolut');
  }
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(rootDir, 0o700);
  const filePath = path.join(rootDir, 'memory.json');
  let pending = Promise.resolve();

  function validateKey(key) {
    if (typeof key !== 'string' || !key.trim() || key.length > 160 ||
        /[\u0000-\u001f\u007f]/.test(key)) {
      throw new Error('key memori harus 1-160 karakter teks');
    }
    return key.trim();
  }

  function totalBytes(records) {
    return Object.values(records).reduce((total, record) => total + record.bytes, 0);
  }

  async function withLock(callback) {
    const current = pending.catch(() => {}).then(callback);
    pending = current;
    try { return await current; }
    finally {
      if (pending === current) pending = Promise.resolve();
    }
  }

  async function readStore() {
    let text;
    try { text = await fsp.readFile(filePath, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return Object.create(null);
      throw error;
    }
    let store;
    try { store = JSON.parse(text); }
    catch { throw new Error('file memori Copilot rusak dan tidak bisa dibaca'); }
    if (!store || store.version !== 1 || !store.records ||
        typeof store.records !== 'object' || Array.isArray(store.records)) {
      throw new Error('format memori Copilot tidak valid');
    }
    for (const [key, record] of Object.entries(store.records)) {
      if (!key || !record || typeof record.value !== 'string' ||
          !Number.isSafeInteger(record.bytes) || record.bytes !== Buffer.byteLength(key) + Buffer.byteLength(record.value) ||
          !Number.isFinite(record.updatedAt)) {
        throw new Error('metadata memori Copilot tidak valid');
      }
    }
    return store.records;
  }

  async function writeStore(records) {
    const tempPath = path.join(rootDir,
      '.memory.' + crypto.randomBytes(8).toString('hex') + '.tmp');
    try {
      await fsp.writeFile(tempPath, JSON.stringify({ version: 1, records }), { mode: 0o600, flag: 'wx' });
      await fsp.rename(tempPath, filePath);
      await fsp.chmod(filePath, 0o600);
    } catch (error) {
      try { await fsp.unlink(tempPath); }
      catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') console.error('[copilot] gagal membersihkan file memori sementara', cleanupError);
      }
      throw error;
    }
  }

  async function put(inputKey, inputValue) {
    const key = validateKey(inputKey);
    if (typeof inputValue !== 'string') throw new Error('memori Copilot hanya menerima data teks');
    return withLock(async () => {
      const records = await readStore();
      const existing = Object.hasOwn(records, key) ? records[key] : null;
      if (!existing && Object.keys(records).length >= maxRecords) {
        throw new Error('jumlah memori Copilot sudah mencapai batas');
      }
      const bytes = Buffer.byteLength(key) + Buffer.byteLength(inputValue);
      const usedBytes = totalBytes(records) - (existing ? existing.bytes : 0) + bytes;
      if (usedBytes > maxBytes) throw new Error('batas ukuran memori Copilot akan terlampaui');
      const updatedAt = Date.now();
      const next = Object.assign(Object.create(null), records, {
        [key]: { value: inputValue, bytes, updatedAt }
      });
      await writeStore(next);
      return { key, bytes, usedBytes, maxBytes, updatedAt };
    });
  }

  async function get(inputKey, offset = 0, limit = 12000) {
    const key = validateKey(inputKey);
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 20000) {
      throw new Error('offset atau limit pembacaan memori tidak valid');
    }
    return withLock(async () => {
      const records = await readStore();
      const record = Object.hasOwn(records, key) ? records[key] : null;
      if (!record) throw new Error('memori Copilot tidak ditemukan');
      const content = record.value.slice(offset, offset + limit);
      return {
        key,
        content,
        offset,
        nextOffset: offset + content.length,
        hasMore: offset + content.length < record.value.length,
        characters: record.value.length,
        bytes: record.bytes,
        updatedAt: record.updatedAt
      };
    });
  }

  async function list(offset = 0, limit = 100) {
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('offset atau limit daftar memori tidak valid');
    }
    return withLock(async () => {
      const records = await readStore();
      const entries = Object.entries(records)
        .sort(([left], [right]) => left.localeCompare(right))
        .slice(offset, offset + limit)
        .map(([key, record]) => ({ key, bytes: record.bytes, updatedAt: record.updatedAt }));
      return {
        entries,
        offset,
        nextOffset: offset + entries.length,
        count: Object.keys(records).length,
        usedBytes: totalBytes(records),
        maxBytes
      };
    });
  }

  async function search(inputQuery, limit = 10) {
    if (typeof inputQuery !== 'string' || !inputQuery.trim() || inputQuery.length > 120 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
      throw new Error('query atau limit pencarian memori tidak valid');
    }
    const query = inputQuery.trim().toLocaleLowerCase();
    return withLock(async () => {
      const records = await readStore();
      const matches = [];
      for (const [key, record] of Object.entries(records)) {
        const keyMatch = key.toLocaleLowerCase().includes(query);
        const matchAt = record.value.toLocaleLowerCase().indexOf(query);
        if (!keyMatch && matchAt < 0) continue;
        const start = matchAt < 0 ? 0 : Math.max(0, matchAt - 100);
        matches.push({
          key,
          bytes: record.bytes,
          snippet: record.value.slice(start, start + 240),
          updatedAt: record.updatedAt
        });
        if (matches.length >= limit) break;
      }
      return { query: inputQuery.trim(), matches };
    });
  }

  async function remove(inputKey) {
    const key = validateKey(inputKey);
    return withLock(async () => {
      const records = await readStore();
      if (!Object.hasOwn(records, key)) return { deleted: false, key };
      const next = Object.assign(Object.create(null), records);
      delete next[key];
      await writeStore(next);
      return { deleted: true, key, usedBytes: totalBytes(next), maxBytes };
    });
  }

  return { get, list, put, remove, search };
}

module.exports = { MAX_MEMORY_BYTES, createCopilotMemory };
