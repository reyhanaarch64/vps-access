'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { normalizePublicUrl, safeFetch } = require('./web-search');

const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const MAX_CHAT_MEDIA_BYTES = 100 * 1024 * 1024;
const MEDIA_TYPES = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
  ['image/avif', '.avif'],
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['video/ogg', '.ogv'],
  ['video/quicktime', '.mov']
]);
const EXTENSION_MEDIA_TYPES = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.avif', 'image/avif'],
  ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.webm', 'video/webm'],
  ['.ogv', 'video/ogg'], ['.mov', 'video/quicktime']
]);
const CHAT_ID_PATTERN = /^[a-f0-9]{24}$/;
const ASSET_ID_PATTERN = /^[a-f0-9]{32}$/;

function mediaTypeForPath(filePath) {
  return EXTENSION_MEDIA_TYPES.get(path.extname(filePath).toLowerCase()) || '';
}

function createCopilotMediaStore({
  rootDir,
  fetchUrl = safeFetch,
  maxMediaBytes = MAX_MEDIA_BYTES,
  maxChatBytes = MAX_CHAT_MEDIA_BYTES
}) {
  if (typeof rootDir !== 'string' || !path.isAbsolute(rootDir)) {
    throw new Error('folder media visualisasi harus berupa path absolut');
  }
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(rootDir, 0o700);
  const locks = new Map();

  function chatDirectory(chatId) {
    if (typeof chatId !== 'string' || !CHAT_ID_PATTERN.test(chatId)) {
      throw new Error('id chat untuk media visualisasi tidak valid');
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
        if (cleanupError.code !== 'ENOENT') console.error('[copilot] gagal membersihkan media sementara', cleanupError);
      }
      throw error;
    }
  }

  async function usedBytes(directory) {
    let names;
    try { names = await fsp.readdir(directory, { withFileTypes: true }); }
    catch (error) {
      if (error.code === 'ENOENT') return 0;
      throw error;
    }
    let total = 0;
    for (const name of names) {
      if (!name.isFile()) continue;
      total += (await fsp.stat(path.join(directory, name.name))).size;
    }
    return total;
  }

  async function importRemote(chatId, inputUrl) {
    const url = normalizePublicUrl(inputUrl);
    if (url.protocol !== 'https:') throw new Error('media remote hanya mendukung URL HTTPS');
    return withChatLock(chatId, async () => {
      const directory = chatDirectory(chatId);
      await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
      await fsp.chmod(directory, 0o700);
      const response = await fetchUrl(url.href, { maxBytes: maxMediaBytes, httpsOnly: true });
      const finalUrl = normalizePublicUrl(response.url || url.href);
      const contentType = typeof response.contentType === 'string'
        ? response.contentType.split(';', 1)[0].trim().toLowerCase()
        : '';
      const extension = MEDIA_TYPES.get(contentType);
      if (finalUrl.protocol !== 'https:' || !Number.isInteger(response.status) ||
          response.status < 200 || response.status >= 300 || !extension) {
        throw new Error('URL CDN tidak mengembalikan gambar atau video yang didukung');
      }
      if (!Buffer.isBuffer(response.body) || !response.body.length || response.body.length > maxMediaBytes) {
        throw new Error('ukuran media CDN tidak valid atau melewati batas per file');
      }
      const currentBytes = await usedBytes(directory);
      if (currentBytes + response.body.length > maxChatBytes) {
        throw new Error('batas penyimpanan media visualisasi per chat akan terlampaui');
      }
      const assetId = crypto.randomBytes(16).toString('hex');
      const filePath = path.join(directory, assetId + extension);
      await writeAtomic(filePath, response.body);
      return {
        assetId,
        filePath,
        contentType,
        bytes: response.body.length
      };
    });
  }

  async function getAsset(chatId, assetId) {
    if (typeof assetId !== 'string' || !ASSET_ID_PATTERN.test(assetId)) return null;
    const directory = chatDirectory(chatId);
    for (const extension of MEDIA_TYPES.values()) {
      const filePath = path.join(directory, assetId + extension);
      try {
        const stat = await fsp.stat(filePath);
        if (!stat.isFile()) continue;
        const contentType = mediaTypeForPath(filePath);
        return { filePath, contentType, bytes: stat.size };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return null;
  }

  async function removeAsset(chatId, assetId) {
    if (typeof assetId !== 'string' || !ASSET_ID_PATTERN.test(assetId)) return false;
    return withChatLock(chatId, async () => {
      const directory = chatDirectory(chatId);
      for (const extension of MEDIA_TYPES.values()) {
        const filePath = path.join(directory, assetId + extension);
        try {
          await fsp.unlink(filePath);
          return true;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      return false;
    });
  }

  async function deleteChat(chatId) {
    await withChatLock(chatId, async () => {
      await fsp.rm(chatDirectory(chatId), { recursive: true, force: true });
    });
  }

  return { deleteChat, getAsset, importRemote, removeAsset };
}

module.exports = {
  MAX_CHAT_MEDIA_BYTES,
  MAX_MEDIA_BYTES,
  createCopilotMediaStore,
  mediaTypeForPath
};
