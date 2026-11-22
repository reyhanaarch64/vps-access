'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createCopilotMediaStore } = require('./media-store');

test('caches supported public HTTPS media per chat and deletes it with the chat', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-media-store-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const store = createCopilotMediaStore({
    rootDir,
    async fetchUrl(url, options) {
      assert.equal(url, 'https://cdn.example/image.png');
      assert.equal(options.httpsOnly, true);
      return { status: 200, contentType: 'image/png', body: Buffer.from('png-bytes') };
    }
  });
  const chatId = 'a'.repeat(24);
  const asset = await store.importRemote(chatId, 'https://cdn.example/image.png');
  assert.equal(asset.contentType, 'image/png');
  assert.equal(await fs.readFile(asset.filePath, 'utf8'), 'png-bytes');
  assert.equal((await store.getAsset(chatId, asset.assetId)).filePath, asset.filePath);
  await store.deleteChat(chatId);
  assert.equal(await store.getAsset(chatId, asset.assetId), null);
});

test('rejects private URLs, unsupported media, oversized media, and quota overruns', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-media-store-limits-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  let fetches = 0;
  const store = createCopilotMediaStore({
    rootDir,
    maxMediaBytes: 4,
    maxChatBytes: 5,
    async fetchUrl() {
      fetches++;
      return { status: 200, contentType: 'text/html', body: Buffer.from('text') };
    }
  });
  await assert.rejects(store.importRemote('b'.repeat(24), 'http://cdn.example/asset.png'), /HTTPS/);
  await assert.rejects(store.importRemote('b'.repeat(24), 'https://cdn.example/page'), /gambar atau video/);
  assert.equal(fetches, 1);

  const validStore = createCopilotMediaStore({
    rootDir,
    maxMediaBytes: 4,
    maxChatBytes: 5,
    async fetchUrl() {
      return { status: 200, contentType: 'image/png', body: Buffer.from('12345') };
    }
  });
  await assert.rejects(validStore.importRemote('c'.repeat(24), 'https://cdn.example/large'), /ukuran media/);

  const quotaStore = createCopilotMediaStore({
    rootDir,
    maxMediaBytes: 10,
    maxChatBytes: 4,
    async fetchUrl() {
      return { status: 200, contentType: 'image/png', body: Buffer.from('12345') };
    }
  });
  await assert.rejects(quotaStore.importRemote('d'.repeat(24), 'https://cdn.example/over-quota'), /batas penyimpanan/);

  const downgradeStore = createCopilotMediaStore({
    rootDir,
    async fetchUrl(url) {
      return {
        url: url.replace('https://', 'http://'),
        status: 200,
        contentType: 'image/png',
        body: Buffer.from('image')
      };
    }
  });
  await assert.rejects(
    downgradeStore.importRemote('e'.repeat(24), 'https://cdn.example/downgrade'),
    /gambar atau video/
  );
});
