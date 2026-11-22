'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MAX_MEMORY_BYTES, createCopilotMemory } = require('./memory');

test('stores global memory across instances and supports list, search, update, and removal', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-memory-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const memory = createCopilotMemory({ rootDir });
  await memory.put('preference/language', 'lebih suka jawaban ringkas');
  assert.equal((await memory.get('preference/language')).content, 'lebih suka jawaban ringkas');
  assert.deepEqual((await memory.search('jawaban')).matches.map(item => item.key), ['preference/language']);
  assert.equal((await memory.list()).count, 1);
  assert.equal((await createCopilotMemory({ rootDir }).get('preference/language')).content, 'lebih suka jawaban ringkas');

  await memory.put('preference/language', 'gunakan Bahasa Indonesia');
  assert.equal((await memory.get('preference/language')).content, 'gunakan Bahasa Indonesia');
  assert.equal((await memory.remove('preference/language')).deleted, true);
  assert.equal((await memory.list()).count, 0);
});

test('enforces a global text quota and validates keys and values', async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-memory-limit-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const memory = createCopilotMemory({ rootDir, maxBytes: 16 });
  assert.equal(MAX_MEMORY_BYTES, 5 * 1024 * 1024);
  await memory.put('a', '123456789');
  await assert.rejects(memory.put('b', '123456789012345'), /batas ukuran memori/);
  await assert.rejects(memory.put('bad\nkey', 'x'), /key memori/);
  await assert.rejects(memory.put('binary', Buffer.from([1, 2])), /hanya menerima data teks/);
});
