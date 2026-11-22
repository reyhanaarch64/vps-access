'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MAX_CHAT_BYTES, RECORD_TTL_MS, createIndexDatabase } = require('./index-database');

test('stores text records per chat and supports list, read, search, update, and removal', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-index-db-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const indexDatabase = createIndexDatabase({ rootDir });
  t.after(() => indexDatabase.close());
  const firstChat = 'a'.repeat(24);
  const secondChat = 'b'.repeat(24);

  const stored = await indexDatabase.put(firstChat, 'quiz/latest', '{"score":2}');
  assert.equal(stored.usedBytes, Buffer.byteLength('quiz/latest{"score":2}'));
  assert.equal((await indexDatabase.get(firstChat, 'quiz/latest')).content, '{"score":2}');
  assert.deepEqual((await indexDatabase.search(firstChat, 'score')).matches.map(item => item.key), ['quiz/latest']);
  assert.equal((await indexDatabase.list(firstChat)).count, 1);
  assert.equal((await indexDatabase.list(secondChat)).count, 0);

  await indexDatabase.put(firstChat, 'quiz/latest', '{"score":3}');
  assert.equal((await indexDatabase.get(firstChat, 'quiz/latest')).content, '{"score":3}');
  assert.equal((await indexDatabase.remove(firstChat, 'quiz/latest')).deleted, true);
  assert.equal((await indexDatabase.list(firstChat)).count, 0);
  await indexDatabase.deleteChat(firstChat);
});

test('enforces the per-chat byte quota and accepts text values only', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-index-db-limit-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const indexDatabase = createIndexDatabase({ rootDir, maxChatBytes: 32 });
  t.after(() => indexDatabase.close());
  const chatId = 'c'.repeat(24);
  await indexDatabase.put(chatId, 'a', '1234567890');
  await assert.rejects(indexDatabase.put(chatId, 'b', '123456789012345678901234567890'), /batas ukuran index database/);
  await assert.rejects(indexDatabase.put(chatId, 'binary', Buffer.from([1, 2])), /hanya menerima data teks/);
  assert.equal((await indexDatabase.list(chatId)).count, 1);
});

test('rejects invalid keys and unsafe chat identifiers', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-index-db-key-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const indexDatabase = createIndexDatabase({ rootDir });
  t.after(() => indexDatabase.close());
  await assert.rejects(indexDatabase.put('../escape', 'key', 'text'), /id chat/);
  await assert.rejects(indexDatabase.put('d'.repeat(24), '\0', 'text'), /key index database/);
  await indexDatabase.put('d'.repeat(24), 'toString', 'text');
  await indexDatabase.put('d'.repeat(24), '__proto__', 'safe');
  assert.equal((await indexDatabase.get('d'.repeat(24), 'toString')).content, 'text');
  assert.equal((await indexDatabase.get('d'.repeat(24), '__proto__')).content, 'safe');
});

test('uses a 20 MiB quota and expires temporary records after 12 hours', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-index-db-expiry-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  let now = 1000;
  const indexDatabase = createIndexDatabase({
    rootDir,
    clock: () => now,
    cleanupIntervalMs: RECORD_TTL_MS
  });
  t.after(() => indexDatabase.close());
  const chatId = 'e'.repeat(24);

  assert.equal(MAX_CHAT_BYTES, 20 * 1024 * 1024);
  assert.equal(RECORD_TTL_MS, 12 * 60 * 60 * 1000);
  await indexDatabase.put(chatId, 'temporary', 'data');
  now += RECORD_TTL_MS - 1;
  assert.equal((await indexDatabase.cleanupExpired()).deletedRecords, 0);
  now++;
  assert.equal((await indexDatabase.cleanupExpired()).deletedRecords, 1);
  assert.equal((await indexDatabase.list(chatId)).count, 0);
});

test('periodically purges index records that pass the configured retention time', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-index-db-scheduled-expiry-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  let now = 1000;
  const indexDatabase = createIndexDatabase({
    rootDir,
    clock: () => now,
    recordTtlMs: 10,
    cleanupIntervalMs: 15
  });
  t.after(() => indexDatabase.close());
  const chatId = 'f'.repeat(24);
  await indexDatabase.put(chatId, 'temporary', 'data');
  now += 10;
  await new Promise(resolve => setTimeout(resolve, 45));
  const index = JSON.parse(await fs.readFile(path.join(rootDir, chatId, 'index.json'), 'utf8'));
  assert.deepEqual(index.records, {});
  assert.equal((await indexDatabase.list(chatId)).count, 0);
});
