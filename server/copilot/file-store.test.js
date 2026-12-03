'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const archiver = require('archiver');
const test = require('node:test');
const { createCopilotFileStore } = require('./file-store');

async function makeZip(entries) {
  const zip = archiver('zip');
  const chunks = [];
  zip.on('data', chunk => chunks.push(chunk));
  for (const entry of entries) zip.append(entry.content, { name: entry.name });
  await zip.finalize();
  return Buffer.concat(chunks);
}

async function createStore(t) {
  const temp = await fs.mkdtemp(path.join('/tmp', 'copilot-file-store-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const rootDir = path.join(temp, 'files');
  const destination = path.join(temp, 'scope');
  await fs.mkdir(destination);
  const store = createCopilotFileStore({
    rootDir,
    scope: destination,
    guard: async value => {
      const target = path.resolve(value);
      if (target !== temp && !target.startsWith(temp + path.sep)) {
        throw new Error('path di luar scope');
      }
      return target;
    }
  });
  return { temp, rootDir, destination, store };
}

const CHAT = 'a'.repeat(24);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('stores text files physically, preserves duplicate names, and lists by chat', async t => {
  const { rootDir, store } = await createStore(t);
  const first = await store.add(CHAT, 'notes.txt', Readable.from(['hello']));
  const second = await store.add(CHAT, 'notes.txt', Readable.from(['world']));

  assert.notEqual(first.id, second.id);
  assert.equal(first.originalName, second.originalName);
  assert.equal(first.category, 'text');
  assert.equal((await fs.readFile((await store.getPath(first.id)).path, 'utf8')), 'hello');
  assert.deepEqual(JSON.parse(await store.readText(second.id)).content, 'world');
  const restored = createCopilotFileStore({ rootDir, scope: '/tmp' });
  assert.equal(restored.get(first.id).originalName, 'notes.txt');
  assert.equal(JSON.parse(await restored.readText(first.id)).content, 'hello');
  const firstPage = await store.list({ chatId: CHAT, limit: 1 });
  assert.equal(firstPage.files.length, 1);
  assert.equal(firstPage.total, 2);
  assert.equal(firstPage.nextOffset, 1);
  assert.equal((await store.list({ chatId: CHAT, offset: 1, limit: 1 })).nextOffset, null);
  assert.equal(await fs.stat(path.join(rootDir, 'text')).then(stat => stat.isDirectory()), true);
});

test('accepts UTF-8 dotfiles as text attachments', async t => {
  const { store } = await createStore(t);
  assert.deepEqual(store.getFileType('.env'), { category: 'text', mimeType: 'text/plain' });
  assert.deepEqual(store.getFileType('.env.local'), { category: 'text', mimeType: 'text/plain' });

  const env = await store.add(CHAT, '.env', Readable.from(['PORT=3000\n']));
  const local = await store.add(CHAT, '.env.local', Readable.from(['MODE=development\n']));
  assert.equal(env.category, 'text');
  assert.equal(local.category, 'text');
  assert.equal(JSON.parse(await store.readText(env.id)).content, 'PORT=3000\n');
  await assert.rejects(store.add(CHAT, '.secret', Readable.from([Buffer.from([0, 1, 2])])), /binary/);
});

test('keeps only the six newest images and two newest videos per account', async t => {
  const { store } = await createStore(t);
  const images = [];
  for (let index = 0; index < 7; index++) {
    images.push(await store.add(CHAT, 'same.png', Readable.from([png, Buffer.from(String(index))])));
  }
  assert.equal(store.get(images[0].id).available, false);
  assert.equal(await store.getPath(images[0].id), null);
  assert.equal(store.get(images[6].id).available, true);
  assert.equal((await store.list({ category: 'images' })).files.filter(file => file.available).length, 6);

  const videos = [];
  for (let index = 0; index < 3; index++) {
    videos.push(await store.add(CHAT, 'clip.mp4', Readable.from([Buffer.from('0000ftypisom')])));
  }
  assert.equal(store.get(videos[0].id).available, false);
  assert.equal((await store.list({ category: 'videos' })).files.filter(file => file.available).length, 2);
});

test('rejects unsupported binary, audio, and mismatched media types', async t => {
  const { store } = await createStore(t);
  await assert.rejects(store.add(CHAT, 'sound.mp3', Readable.from(['audio'])), /tidak didukung/);
  await assert.rejects(store.add(CHAT, 'fake.png', Readable.from(['not a png'])), /tidak cocok/);
  await assert.rejects(store.add(CHAT, 'fake.txt', Readable.from([
    Buffer.alloc(9000, 0x61), Buffer.from([0, 1, 2])
  ])), /binary/);
  assert.equal((await store.list()).files.length, 0);
});

test('extracts ZIP files without overwriting existing files and rejects path traversal', async t => {
  const { destination, store } = await createStore(t);
  await fs.writeFile(path.join(destination, 'notes.txt'), 'existing');
  const archive = await store.add(CHAT, 'bundle.zip', Readable.from([
    await makeZip([{ name: 'notes.txt', content: 'from zip' }, { name: 'nested/readme.md', content: 'hello' }])
  ]));
  const result = JSON.parse(await store.extractArchive(archive.id, destination));
  assert.equal(result.extractedFiles, 2);
  assert.equal(await fs.readFile(path.join(destination, 'notes (2).txt'), 'utf8'), 'from zip');
  assert.equal(await fs.readFile(path.join(destination, 'nested/readme.md'), 'utf8'), 'hello');

  const zipSlip = await makeZip([{ name: 'xx/escape.txt', content: 'nope' }]);
  const safeName = Buffer.from('xx/escape.txt');
  const unsafeName = Buffer.from('../escape.txt');
  let nameOffset = zipSlip.indexOf(safeName);
  while (nameOffset >= 0) {
    unsafeName.copy(zipSlip, nameOffset);
    nameOffset = zipSlip.indexOf(safeName, nameOffset + unsafeName.length);
  }
  const malicious = await store.add(CHAT, 'bad.zip', Readable.from([zipSlip]));
  await assert.rejects(store.extractArchive(malicious.id, destination), /path|relative/i);
  await assert.rejects(fs.stat(path.join(path.dirname(destination), 'escape.txt')), { code: 'ENOENT' });
});
