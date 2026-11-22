'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

const MAX_CHAT_BYTES = 20 * 1024 * 1024;
const MAX_RECORDS = 10000;
const RECORD_TTL_MS = 12 * 60 * 60 * 1000;
const CHAT_ID_PATTERN = /^[a-f0-9]{24}$/;

function createIndexDatabase({
  rootDir,
  maxChatBytes = MAX_CHAT_BYTES,
  maxRecords = MAX_RECORDS,
  recordTtlMs = RECORD_TTL_MS,
  cleanupIntervalMs = RECORD_TTL_MS,
  clock = Date.now
}) {
  if (typeof rootDir !== 'string' || !path.isAbsolute(rootDir)) {
    throw new Error('folder index database harus berupa path absolut');
  }
  if (!Number.isSafeInteger(recordTtlMs) || recordTtlMs < 1 ||
      !Number.isSafeInteger(cleanupIntervalMs) || cleanupIntervalMs < 1 ||
      typeof clock !== 'function') {
    throw new Error('konfigurasi retensi index database tidak valid');
  }
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(rootDir, 0o700);
  const locks = new Map();

  function getChatDirectory(chatId) {
    if (typeof chatId !== 'string' || !CHAT_ID_PATTERN.test(chatId)) {
      throw new Error('id chat untuk index database tidak valid');
    }
    return path.join(rootDir, chatId);
  }

  async function withChatLock(chatId, callback) {
    const previous = locks.get(chatId) || Promise.resolve();
    const current = previous.catch(() => {}).then(callback);
    locks.set(chatId, current);
    try { return await current; }
    finally {
      if (locks.get(chatId) === current) locks.delete(chatId);
    }
  }

  async function ensureChatDirectory(chatId) {
    const directory = getChatDirectory(chatId);
    await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
    await fsp.chmod(directory, 0o700);
    return directory;
  }

  async function readIndex(chatId, now = clock()) {
    const directory = await ensureChatDirectory(chatId);
    let text;
    try { text = await fsp.readFile(path.join(directory, 'index.json'), 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return { directory, records: {} };
      throw error;
    }
    let index;
    try { index = JSON.parse(text); }
    catch { throw new Error('index database chat rusak dan tidak bisa dibaca'); }
    if (!index || index.version !== 1 || !index.records ||
        typeof index.records !== 'object' || Array.isArray(index.records)) {
      throw new Error('format index database chat tidak valid');
    }
    for (const [key, record] of Object.entries(index.records)) {
      if (!key || !record || !Number.isSafeInteger(record.bytes) || record.bytes < 0 ||
          !Number.isFinite(record.updatedAt)) {
        throw new Error('metadata index database chat tidak valid');
      }
    }
    const records = index.records;
    const expiredKeys = Object.entries(records)
      .filter(([, record]) => now - record.updatedAt >= recordTtlMs)
      .map(([key]) => key);
    if (expiredKeys.length) {
      const activeRecords = { ...records };
      const previousValues = new Map();
      for (const key of expiredKeys) {
        try { previousValues.set(key, await fsp.readFile(dataFile(directory, key))); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        delete activeRecords[key];
      }
      try {
        for (const key of expiredKeys) {
          try { await fsp.unlink(dataFile(directory, key)); }
          catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        }
        await writeIndex(directory, activeRecords);
      } catch (error) {
        const rollbackErrors = [];
        for (const [key, value] of previousValues) {
          try { await writeAtomic(dataFile(directory, key), value); }
          catch (rollbackError) { rollbackErrors.push(rollbackError); }
        }
        if (rollbackErrors.length) {
          throw new AggregateError([error, ...rollbackErrors], 'index database gagal dibersihkan dan rollback record juga gagal');
        }
        throw error;
      }
      return { directory, records: activeRecords, expiredRecords: expiredKeys.length };
    }
    return { directory, records, expiredRecords: 0 };
  }

  async function writeAtomic(filePath, data) {
    const tempPath = path.join(path.dirname(filePath),
      '.' + path.basename(filePath) + '.' + crypto.randomBytes(8).toString('hex') + '.tmp');
    try {
      await fsp.writeFile(tempPath, data, { mode: 0o600, flag: 'wx' });
      await fsp.rename(tempPath, filePath);
      await fsp.chmod(filePath, 0o600);
    } catch (error) {
      try { await fsp.unlink(tempPath); }
      catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') console.error('[copilot] gagal membersihkan file index database sementara', cleanupError);
      }
      throw error;
    }
  }

  function dataFile(directory, key) {
    return path.join(directory, crypto.createHash('sha256').update(key).digest('hex') + '.txt');
  }

  function totalBytes(records) {
    return Object.values(records).reduce((total, record) => total + record.bytes, 0);
  }

  async function writeIndex(directory, records) {
    await writeAtomic(path.join(directory, 'index.json'), JSON.stringify({ version: 1, records }));
  }

  function validateKey(key) {
    if (typeof key !== 'string' || !key.trim() || key.length > 160 || /[\u0000-\u001f\u007f]/.test(key)) {
      throw new Error('key index database harus 1-160 karakter teks');
    }
    return key.trim();
  }

  function validateValue(value) {
    if (typeof value !== 'string') throw new Error('index database hanya menerima data teks');
    return value;
  }

  async function put(chatId, inputKey, inputValue) {
    const key = validateKey(inputKey);
    const value = validateValue(inputValue);
    await ready;
    return withChatLock(chatId, async () => {
      const { directory, records } = await readIndex(chatId);
      const existing = Object.hasOwn(records, key) ? records[key] : null;
      if (!existing && Object.keys(records).length >= maxRecords) {
        throw new Error('jumlah record index database sudah mencapai batas');
      }
      const keyBytes = Buffer.byteLength(key);
      const bytes = keyBytes + Buffer.byteLength(value);
      const nextRecords = { ...records, [key]: { bytes, updatedAt: clock() } };
      const usedBytes = totalBytes(records) - (existing ? existing.bytes : 0) + bytes;
      if (usedBytes > maxChatBytes) {
        throw new Error('batas ukuran index database per chat akan terlampaui');
      }
      const filePath = dataFile(directory, key);
      let previousValue = null;
      if (existing) previousValue = await fsp.readFile(filePath);
      await writeAtomic(filePath, value);
      try { await writeIndex(directory, nextRecords); }
      catch (error) {
        try {
          if (previousValue) await writeAtomic(filePath, previousValue);
          else await fsp.unlink(filePath);
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], 'index database gagal disimpan dan rollback record juga gagal');
        }
        throw error;
      }
      return { key, bytes, usedBytes, maxBytes: maxChatBytes, updatedAt: nextRecords[key].updatedAt };
    });
  }

  async function get(chatId, inputKey, offset = 0, limit = 12000) {
    const key = validateKey(inputKey);
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 20000) {
      throw new Error('offset atau limit pembacaan index database tidak valid');
    }
    await ready;
    return withChatLock(chatId, async () => {
      const { directory, records } = await readIndex(chatId);
      const record = Object.hasOwn(records, key) ? records[key] : null;
      if (!record) throw new Error('record index database tidak ditemukan');
      const value = await fsp.readFile(dataFile(directory, key), 'utf8');
      const content = value.slice(offset, offset + limit);
      return {
        key,
        content,
        offset,
        nextOffset: offset + content.length,
        hasMore: offset + content.length < value.length,
        characters: value.length,
        bytes: record.bytes
      };
    });
  }

  async function list(chatId, offset = 0, limit = 100) {
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('offset atau limit daftar index database tidak valid');
    }
    await ready;
    return withChatLock(chatId, async () => {
      const { records } = await readIndex(chatId);
      const entries = Object.entries(records)
        .sort(([left], [right]) => left.localeCompare(right))
        .slice(offset, offset + limit)
        .map(([key, record]) => ({ key, bytes: record.bytes, updatedAt: record.updatedAt }));
      const usedBytes = totalBytes(records);
      return { entries, offset, nextOffset: offset + entries.length, count: Object.keys(records).length, usedBytes, maxBytes: maxChatBytes };
    });
  }

  async function search(chatId, inputQuery, limit = 10) {
    if (typeof inputQuery !== 'string' || !inputQuery.trim() || inputQuery.length > 120 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
      throw new Error('query atau limit pencarian index database tidak valid');
    }
    await ready;
    const query = inputQuery.trim().toLocaleLowerCase();
    return withChatLock(chatId, async () => {
      const { directory, records } = await readIndex(chatId);
      const matches = [];
      for (const [key, record] of Object.entries(records)) {
        const content = await fsp.readFile(dataFile(directory, key), 'utf8');
        const keyMatch = key.toLocaleLowerCase().includes(query);
        const matchAt = content.toLocaleLowerCase().indexOf(query);
        if (!keyMatch && matchAt < 0) continue;
        const start = matchAt < 0 ? 0 : Math.max(0, matchAt - 100);
        matches.push({
          key,
          bytes: record.bytes,
          snippet: content.slice(start, start + 240),
          updatedAt: record.updatedAt
        });
        if (matches.length >= limit) break;
      }
      return { query: inputQuery.trim(), matches };
    });
  }

  async function remove(chatId, inputKey) {
    const key = validateKey(inputKey);
    await ready;
    return withChatLock(chatId, async () => {
      const { directory, records } = await readIndex(chatId);
      const existing = Object.hasOwn(records, key) ? records[key] : null;
      if (!existing) return { deleted: false, key };
      const filePath = dataFile(directory, key);
      const previousValue = await fsp.readFile(filePath);
      await fsp.unlink(filePath);
      const nextRecords = { ...records };
      delete nextRecords[key];
      try { await writeIndex(directory, nextRecords); }
      catch (error) {
        try { await writeAtomic(filePath, previousValue); }
        catch (rollbackError) {
          throw new AggregateError([error, rollbackError], 'index database gagal diperbarui dan rollback record juga gagal');
        }
        throw error;
      }
      return { deleted: true, key, usedBytes: totalBytes(nextRecords), maxBytes: maxChatBytes };
    });
  }

  async function deleteChat(chatId) {
    await ready;
    await withChatLock(chatId, async () => {
      await fsp.rm(getChatDirectory(chatId), { recursive: true, force: true });
    });
  }

  async function cleanupExpired(now = clock()) {
    let deletedRecords = 0;
    for (const entry of await fsp.readdir(rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !CHAT_ID_PATTERN.test(entry.name)) continue;
      await withChatLock(entry.name, async () => {
        try {
          const stat = await fsp.lstat(path.join(rootDir, entry.name));
          if (!stat.isDirectory()) return;
        } catch (error) {
          if (error.code === 'ENOENT') return;
          throw error;
        }
        const { expiredRecords } = await readIndex(entry.name, now);
        deletedRecords += expiredRecords;
      });
    }
    return { deletedRecords };
  }

  const ready = cleanupExpired();
  ready.catch(error => console.error('[copilot] gagal membersihkan index database kedaluwarsa', error));
  const cleanupTimer = setInterval(() => {
    cleanupExpired().catch(error => console.error('[copilot] gagal membersihkan index database kedaluwarsa', error));
  }, cleanupIntervalMs);
  cleanupTimer.unref();
  function close() {
    clearInterval(cleanupTimer);
  }

  return { close, cleanupExpired, deleteChat, get, list, put, ready, remove, search };
}

module.exports = { MAX_CHAT_BYTES, RECORD_TTL_MS, createIndexDatabase };
