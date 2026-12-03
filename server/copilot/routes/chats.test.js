'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const registerCopilotChatRoutes = require('./chats');
const buildTimeContext = registerCopilotChatRoutes.buildTimeContext;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createRouteHarness(chat, options = {}) {
  const routes = new Map();
  const app = {
    get: (route, handler) => routes.set('GET ' + route, handler),
    post: (route, handler) => routes.set('POST ' + route, handler),
    delete: (route, handler) => routes.set('DELETE ' + route, handler)
  };
  registerCopilotChatRoutes(app, {
    wrap: handler => handler,
    HttpError,
    guard: options.guard || (async value => value),
    scope: options.scope || path.sep,
    MAX_PROMPT: 12000,
    MAX_FILE: 1024 * 1024,
    path,
    fsp: fs,
    store: { chats: [chat], mcpServers: [] },
    createChatRecord: async () => chat,
    getChat: () => chat,
    approvals: new Map(),
    getClient: async () => ({}),
    sessions: options.sessions || new Map(),
    saveStore: options.saveStore || (() => {}),
    emit: (...args) => options.events && options.events.push(args),
    getSession: async () => options.session || ({}),
    crypto: require('node:crypto'),
    assertSessionConfigReady() {},
    indexDatabase: options.indexDatabase,
    fileStore: options.fileStore,
    mediaStore: options.mediaStore,
    tickets: options.tickets,
    TICKET_MS: options.TICKET_MS
  });
  return routes;
}

test('time context is opt-in and not added to legacy chats', () => {
  const sentAt = Date.parse('2026-11-22T03:27:23Z');
  const legacy = { timeContextEnabled: false, messages: [] };
  assert.equal(buildTimeContext(legacy, sentAt, -420), '');

  const chat = {
    timeContextEnabled: true,
    messages: [{ role: 'user', content: 'previous', at: sentAt - 90 * 60000 }]
  };
  const context = buildTimeContext(chat, sentAt, -420);
  assert.match(context, /^\[time_context\]/);
  assert.match(context, /sent_at_local: 2026-11-22 10:27/);
  assert.match(context, /timezone_offset_minutes: -420/);
  assert.match(context, /gap_since_previous_user_message: 1 jam 30 menit/);
  assert.match(context, /\[\/time_context\]\s*$/);
});

test('message sends attach images and documents but only reference stored videos and archives', async () => {
  const chat = {
    id: 'a'.repeat(24),
    title: 'Chat baru',
    titleSet: false,
    messages: [],
    activities: [],
    running: false
  };
  const files = new Map([
    ['1'.repeat(32), { id: '1'.repeat(32), chatId: chat.id, originalName: 'photo.png', category: 'images', mimeType: 'image/png', size: 12, available: true, path: '/copilot/files/images/photo.png' }],
    ['2'.repeat(32), { id: '2'.repeat(32), chatId: chat.id, originalName: 'bundle.zip', category: 'archives', mimeType: 'application/zip', size: 20, available: true, path: '/copilot/files/archives/bundle.zip' }],
    ['3'.repeat(32), { id: '3'.repeat(32), chatId: chat.id, originalName: 'clip.mp4', category: 'videos', mimeType: 'video/mp4', size: 30, available: true, path: '/copilot/files/videos/clip.mp4' }]
  ]);
  const sent = [];
  const session = { async send(payload) { sent.push(payload); } };
  const routes = createRouteHarness(chat, {
    session,
    fileStore: {
      async getPath(id) { return files.get(id) || null; },
      get(id) { return files.get(id) || null; }
    }
  });
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.value = value; } };
  await routes.get('POST /api/copilot/chats/:id/messages')({
    params: { id: chat.id },
    body: { message: '', fileIds: [...files.keys()] }
  }, response);

  assert.equal(response.statusCode, 202);
  assert.equal(chat.title, 'Chat baru');
  assert.match(sent[0].prompt, /Before responding to the user or using any other tool, call set_title exactly once/);
  assert.deepEqual(sent[0].attachments, [{
    type: 'file', path: '/copilot/files/images/photo.png', displayName: 'photo.png'
  }]);
  assert.match(sent[0].prompt, /bundle\.zip/);
  assert.match(sent[0].prompt, /jangan mengklaim sudah menonton/);
  assert.equal(chat.messages[0].files.length, 3);
});

test('a stopped response is included as incomplete context in the next user prompt', async () => {
  const chat = {
    id: 's'.repeat(24), title: 'Previous title', titleSet: true, messages: [], activities: [], running: false,
    pendingUserStopContext: { at: Date.now(), turnId: 'stopped-turn' }
  };
  let prompt;
  const routes = createRouteHarness(chat, {
    session: { async send(payload) { prompt = payload.prompt; } }
  });
  const response = { status(code) { this.statusCode = code; return this; }, json(value) { this.value = value; } };
  await routes.get('POST /api/copilot/chats/:id/messages')({
    params: { id: chat.id }, body: { message: 'lanjutkan dari bagian tadi', fileIds: [] }
  }, response);

  assert.equal(response.statusCode, 202);
  assert.match(prompt, /The user stopped your previous response before it was complete/);
  assert.match(prompt, /Its last text is partial, not a completed answer/);
  assert.doesNotMatch(prompt, /panel_new_chat_title/);
  assert.equal(chat.pendingUserStopContext, null);
});

test('stop endpoint asks the active session to abort and records the user stop request', async () => {
  const chat = { id: 't'.repeat(24), running: true, stopRequested: false };
  let aborts = 0;
  const session = { async abort() { aborts++; } };
  const routes = createRouteHarness(chat, {
    sessions: new Map([[chat.id, session]])
  });
  const response = { json(value) { this.value = value; } };
  await routes.get('POST /api/copilot/chats/:id/stop')({
    params: { id: chat.id }
  }, response);

  assert.equal(aborts, 1);
  assert.equal(chat.stopRequested, true);
  assert.deepEqual(response.value, { ok: true, running: true });
});

test('Copilot file upload endpoint streams one multipart file into private storage', async () => {
  const chat = { id: 'a'.repeat(24) };
  let stored = null;
  const routes = createRouteHarness(chat, {
    fileStore: {
      async add(chatId, name, stream) {
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        stored = { chatId, name, content: Buffer.concat(chunks).toString('utf8') };
        return { id: 'f'.repeat(32), originalName: name, category: 'text', available: true };
      }
    }
  });
  const boundary = 'copilot-test-boundary';
  const request = Readable.from([
    '--' + boundary + '\r\n' +
      'Content-Disposition: form-data; name="file"; filename="note.txt"\r\n' +
      'Content-Type: text/plain\r\n\r\nhello\r\n' +
      '--' + boundary + '--\r\n'
  ]);
  request.headers = { 'content-type': 'multipart/form-data; boundary=' + boundary };
  request.params = { id: chat.id };
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.value = value; }
  };
  await routes.get('POST /api/copilot/chats/:id/files')(request, response);
  assert.equal(response.statusCode, 201);
  assert.deepEqual(stored, { chatId: chat.id, name: 'note.txt', content: 'hello' });
  assert.equal(response.value.file.id, 'f'.repeat(32));
});

test('file mention autocomplete is limited to scoped regular files', async t => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'copilot-mention-'));
  const outsideRoot = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'copilot-mention-outside-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.after(() => fs.rm(outsideRoot, { recursive: true, force: true }));
  const directory = path.join(root, 'docs');
  await fs.mkdir(path.join(directory, 'subfolder'), { recursive: true });
  await fs.mkdir(path.join(directory, 'my docs'));
  await fs.writeFile(path.join(directory, 'report.txt'), 'report');
  await fs.writeFile(path.join(directory, '.env'), 'PORT=3000\n');
  await fs.writeFile(path.join(directory, 'my docs', 'report one.txt'), 'report');
  const outside = path.join(outsideRoot, 'outside.txt');
  await fs.writeFile(outside, 'outside');
  await fs.symlink(outside, path.join(directory, 'report-link.txt'));
  const routes = createRouteHarness({ id: 'm'.repeat(24) }, {
    scope: root,
    guard: async value => {
      const real = path.resolve(value);
      if (real !== root && !real.startsWith(root + path.sep)) throw new HttpError(403, 'di luar scope');
      return real;
    },
    fileStore: {
      getFileType(name) {
        return path.extname(name) === '.txt' || name.startsWith('.')
          ? { category: 'text', mimeType: 'text/plain' }
          : null;
      }
    }
  });
  let result;
  await routes.get('GET /api/copilot/file-suggestions')({
    query: { q: 'docs/rep' }
  }, { json(value) { result = value; } });

  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].name, 'report.txt');
  assert.equal(result.items[0].type, 'file');
  assert.equal(result.items[0].attachable, true);

  await routes.get('GET /api/copilot/file-suggestions')({
    query: { q: 'docs/my docs/re' }
  }, { json(value) { result = value; } });
  assert.equal(result.items[0].name, 'report one.txt');

  await routes.get('GET /api/copilot/file-suggestions')({
    query: { q: 'docs/.env' }
  }, { json(value) { result = value; } });
  assert.equal(result.items[0].name, '.env');
  assert.equal(result.items[0].category, 'text');
  assert.equal(result.items[0].attachable, true);

  await assert.rejects(routes.get('GET /api/copilot/file-suggestions')({
    query: { q: outside }
  }, { json() {} }), error => error.status === 403);
});

test('file mentions are revalidated, copied privately, and stored without source paths', async t => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'copilot-mention-send-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'note.txt');
  await fs.writeFile(sourcePath, 'hello from filesystem');
  const stat = await fs.stat(sourcePath);
  const chat = {
    id: 'n'.repeat(24), title: 'Existing chat', titleSet: true,
    messages: [], activities: [], running: false
  };
  const stored = {
    id: 'e'.repeat(32), chatId: chat.id, originalName: 'note.txt',
    category: 'text', mimeType: 'text/plain', size: stat.size, available: true
  };
  let storedPath = null;
  let importedContent = '';
  let sentPayload;
  const fileStore = {
    getFileType(name) {
      return path.extname(name) === '.txt' ? { category: 'text', mimeType: 'text/plain' } : null;
    },
    async add(chatId, name, stream) {
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      importedContent = Buffer.concat(chunks).toString('utf8');
      assert.equal(chatId, chat.id);
      assert.equal(name, 'note.txt');
      storedPath = { ...stored, path: '/copilot/files/text/' + stored.id + '.txt' };
      return stored;
    },
    async getPath(id) { return id === stored.id ? storedPath : null; },
    get(id) { return id === stored.id ? stored : null; }
  };
  const routes = createRouteHarness(chat, {
    scope: root,
    guard: async value => {
      const real = await fs.realpath(value);
      if (real !== root && !real.startsWith(root + path.sep)) throw new HttpError(403, 'di luar scope');
      return real;
    },
    fileStore,
    session: { async send(payload) { sentPayload = payload; } }
  });
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.value = value; return this; }
  };
  await routes.get('POST /api/copilot/chats/:id/messages')({
    params: { id: chat.id },
    body: {
      message: 'tolong cek file ini',
      fileIds: [],
      fileMentions: [{ path: sourcePath, size: stat.size, modified: stat.mtimeMs }]
    }
  }, response);

  assert.equal(response.statusCode, 202);
  assert.equal(importedContent, 'hello from filesystem');
  assert.equal(sentPayload.attachments[0].path, storedPath.path);
  assert.equal(chat.messages[0].files[0].source, 'mention');
  assert.equal(JSON.stringify(chat.messages).includes(sourcePath), false);
  chat.running = false;
  chat.events = [];
  let publicChat;
  await routes.get('GET /api/copilot/chats/:id')({
    params: { id: chat.id }
  }, { json(value) { publicChat = value; } });
  assert.equal(publicChat.messages[0].files[0].source, 'mention');
  assert.equal(JSON.stringify(publicChat).includes(sourcePath), false);

  await fs.writeFile(sourcePath, 'changed');
  await assert.rejects(routes.get('POST /api/copilot/chats/:id/messages')({
    params: { id: chat.id },
    body: {
      message: 'kirim ulang',
      fileIds: [],
      fileMentions: [{ path: sourcePath, size: stat.size, modified: stat.mtimeMs }]
    }
  }, response), error => error.status === 409);
});

test('video stream tickets allow authenticated browser playback without buffering the whole file', async () => {
  const chat = { id: 'a'.repeat(24) };
  const tickets = new Map();
  const file = {
    id: 'v'.repeat(32), chatId: chat.id, category: 'videos', originalName: 'clip.mp4',
    mimeType: 'video/mp4', available: true, path: '/copilot/files/videos/clip.mp4'
  };
  const routes = createRouteHarness(chat, {
    tickets,
    fileStore: { async getPath(id) { return id === file.id ? file : null; } }
  });
  let ticketResponse;
  await routes.get('POST /api/copilot/files/:id/stream-ticket')({
    params: { id: file.id }
  }, { json(value) { ticketResponse = value; } });
  const ticketId = ticketResponse.url.slice('/copilot-media/'.length);
  assert.match(ticketId, /^[a-f0-9]{32}$/);
  assert.equal(tickets.get(ticketId).fileId, file.id);

  const response = {
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    type(value) { this.mimeType = value; return this; },
    sendFile(filePath, options, callback) {
      this.filePath = filePath;
      this.options = options;
      callback();
    }
  };
  await routes.get('GET /copilot-media/:ticket')({ params: { ticket: ticketId } }, response);
  assert.equal(response.filePath, file.path);
  assert.equal(response.mimeType, 'video/mp4');
  assert.match(response.headers['Content-Security-Policy'], /media-src 'self'/);
});

test('batch quiz submission saves private keys and responses for Copilot review', async () => {
  const chat = {
    id: 'a'.repeat(24),
    activities: [{
      kind: 'visualization',
      id: 'viz-1',
      spec: {
        elements: [{
          type: 'quiz',
          id: 'q1',
          questions: [
            {
              id: 'choice-1',
              type: 'choice',
              question: '2 + 2?',
              options: [{ id: 'a', label: '3' }, { id: 'b', label: '4' }],
              answer: 'b',
              explanation: 'Basic arithmetic.',
              points: 2
            },
            {
              id: 'essay-1',
              type: 'essay',
              question: 'Explain why.',
              rubric: 'Mentions addition.',
              expectedAnswer: '2 + 2 equals 4.'
            }
          ]
        }]
      }
    }]
  };
  const writes = [];
  const events = [];
  const routes = createRouteHarness(chat, {
    events,
    indexDatabase: {
      async put(...args) { writes.push(args); },
      async remove() {}
    }
  });
  const response = {};
  await routes.get('POST /api/copilot/chats/:id/visualizations/:visualizationId/quiz')({
    params: { id: chat.id, visualizationId: 'viz-1' },
    body: {
      quizId: 'q1',
      answers: [
        { questionId: 'choice-1', optionId: 'a' },
        { questionId: 'essay-1', text: 'because two plus two makes four' }
      ]
    }
  }, { json(value) { response.value = value; } });

  assert.equal(response.value.result.answers.length, 2);
  assert.equal('correctOption' in response.value.result, false);
  assert.equal(writes.length, 1);
  assert.match(writes[0][1], /^quiz\/[a-f0-9]{16}\/q1\//);
  const saved = JSON.parse(writes[0][2]);
  assert.equal(saved.questions[0].correctOption.label, '4');
  assert.equal(saved.questions[0].userAnswer.label, '3');
  assert.equal(saved.questions[1].rubric, 'Mentions addition.');
  assert.equal(saved.questions[1].userAnswer, 'because two plus two makes four');
  assert.equal(chat.activities.at(-1).kind, 'visualization_quiz_result');
  assert.equal(events[0][1], 'visualization_quiz_result');
  const publicResponse = {};
  await routes.get('GET /api/copilot/chats/:id')({
    params: { id: chat.id }
  }, { json(value) { publicResponse.value = value; } });
  const publicQuiz = publicResponse.value.activities[0].spec.elements[0];
  assert.equal(publicQuiz.questions[0].answer, undefined);
  assert.equal(publicQuiz.questions[0].explanation, undefined);
  assert.equal(publicQuiz.questions[1].rubric, undefined);
});

test('chat replay marks assistant events already represented by saved messages', async () => {
  const chat = {
    id: 'c'.repeat(24),
    running: true,
    activeTurnId: 'turn-current',
    messages: [
      { role: 'assistant', turnId: 'turn-old', messageId: 'message-old', content: 'old answer' },
      { role: 'assistant', turnId: 'turn-current', messageId: 'message-current', content: 'current answer' }
    ],
    activities: [],
    events: [
      { seq: 1, type: 'turn_start', data: {} },
      { seq: 2, type: 'assistant_delta', data: { text: 'current ' } },
      {
        seq: 3,
        type: 'assistant_final',
        data: { turnId: 'turn-current', messageId: 'message-current', content: 'current answer' }
      },
      { seq: 4, type: 'tool_start', data: {} }
    ],
    eventSeq: 4
  };
  const routes = createRouteHarness(chat);
  const response = {};
  await routes.get('GET /api/copilot/chats/:id')({
    params: { id: chat.id }
  }, { json(value) { response.value = value; } });

  assert.equal(response.value.replayAssistantThroughSeq, 3);
});

test('quiz submission rejects missing, duplicate, or invalid answers', async () => {
  const chat = {
    id: 'b'.repeat(24),
    activities: [{
      kind: 'visualization',
      id: 'viz-2',
      spec: {
        elements: [{
          type: 'quiz',
          id: 'q1',
          questions: [{
            id: 'choice',
            type: 'choice',
            question: 'pick',
            options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
            answer: 'a'
          }]
        }]
      }
    }]
  };
  const routes = createRouteHarness(chat, {
    indexDatabase: { async put() { assert.fail('invalid answer must not be stored'); } }
  });
  await assert.rejects(routes.get('POST /api/copilot/chats/:id/visualizations/:visualizationId/quiz')({
    params: { id: chat.id, visualizationId: 'viz-2' },
    body: { quizId: 'q1', answers: [] }
  }, { json() {} }), error => error.status === 400);
  await assert.rejects(routes.get('POST /api/copilot/chats/:id/visualizations/:visualizationId/quiz')({
    params: { id: chat.id, visualizationId: 'viz-2' },
    body: { quizId: 'q1', answers: [{ questionId: 'choice', optionId: 'missing' }] }
  }, { json() {} }), error => error.status === 400);
});

test('legacy single-question quiz submissions remain accepted', async () => {
  const chat = {
    id: 'd'.repeat(24),
    activities: [{
      kind: 'visualization',
      id: 'viz-legacy',
      spec: {
        elements: [{
          type: 'quiz',
          id: 'legacy-quiz',
          question: '2 + 2?',
          options: [{ id: 'a', label: '3' }, { id: 'b', label: '4' }],
          answer: 'b'
        }]
      }
    }]
  };
  let saved;
  const routes = createRouteHarness(chat, {
    indexDatabase: { async put(chatId, key, value) { saved = JSON.parse(value); } }
  });
  await routes.get('POST /api/copilot/chats/:id/visualizations/:visualizationId/quiz')({
    params: { id: chat.id, visualizationId: 'viz-legacy' },
    body: { quizId: 'legacy-quiz', optionId: 'a' }
  }, { json() {} });
  assert.equal(saved.questions[0].correctOption.label, '4');
  assert.deepEqual(saved.questions[0].userAnswer, { id: 'a', label: '3' });
});

test('interactive form submissions can be saved without creating a chat message', async () => {
  const chat = {
    id: 'e'.repeat(24),
    messages: [],
    activities: [{
      kind: 'visualization',
      id: 'viz-interaction',
      spec: {
        title: 'Architecture decision',
        elements: [{
          type: 'form',
          id: 'database',
          title: 'Database',
          fields: [
            {
              id: 'engine', type: 'single_choice', label: 'Engine', required: true,
              options: [{ id: 'pg', label: 'PostgreSQL' }, { id: 'sqlite', label: 'SQLite' }]
            },
            { id: 'reason', type: 'textarea', label: 'Reason', required: false, maxLength: 500 }
          ],
          buttons: [{ id: 'save', label: 'Simpan', action: 'save_to_index' }]
        }]
      }
    }]
  };
  let saved;
  const events = [];
  const routes = createRouteHarness(chat, {
    events,
    indexDatabase: {
      async put(chatId, key, value) { saved = { chatId, key, value: JSON.parse(value) }; },
      async remove() {}
    }
  });
  const response = {};
  await routes.get('POST /api/copilot/chats/:id/visualizations/:visualizationId/interactions/:formId/submit')({
    params: { id: chat.id, visualizationId: 'viz-interaction', formId: 'database' },
    body: { buttonId: 'save', values: { engine: 'pg', reason: 'Butuh konsistensi transaksi.' } }
  }, { json(value) { response.value = value; } });

  assert.equal(chat.messages.length, 0);
  assert.equal(saved.chatId, chat.id);
  assert.match(saved.key, /^interaction\/[a-f0-9]{16}\/database\//);
  assert.equal(saved.value.answers[0].value.label, 'PostgreSQL');
  assert.equal(saved.value.answers[1].value, 'Butuh konsistensi transaksi.');
  assert.equal(chat.activities.at(-1).kind, 'visualization_interaction_result');
  assert.equal(chat.activities.at(-1).result.recordKey, saved.key);
  assert.equal(events.at(-1)[1], 'visualization_interaction_result');
  assert.equal(response.value.running, false);
});

test('interactive form submission can send answers into chat and rejects invalid values', async () => {
  const chat = {
    id: 'f'.repeat(24),
    title: 'Chat baru',
    messages: [],
    activities: [{
      kind: 'visualization',
      id: 'viz-send',
      spec: {
        title: 'Decision',
        elements: [{
          type: 'form',
          id: 'choice',
          title: 'Choose a cache',
          fields: [
            {
              id: 'cache', type: 'single_choice', label: 'Cache', required: true,
              options: [{ id: 'redis', label: 'Redis' }, { id: 'none', label: 'None' }]
            },
            { id: 'reason', type: 'textarea', label: 'Reason', required: false, maxLength: 300 }
          ],
          buttons: [{ id: 'send', label: 'Kirim', action: 'send_to_chat' }]
        }]
      }
    }],
    running: false
  };
  const sent = [];
  const routes = createRouteHarness(chat, {
    session: { async send(payload) { sent.push(payload); } }
  });
  const submit = routes.get('POST /api/copilot/chats/:id/visualizations/:visualizationId/interactions/:formId/submit');
  await assert.rejects(submit({
    params: { id: chat.id, visualizationId: 'viz-send', formId: 'choice' },
    body: { buttonId: 'send', values: { cache: 'unknown' } }
  }, { json() {} }), error => error.status === 400);
  assert.equal(chat.messages.length, 0);

  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.value = value; }
  };
  await submit({
    params: { id: chat.id, visualizationId: 'viz-send', formId: 'choice' },
    body: { buttonId: 'send', values: { cache: 'redis', reason: '@mcp/not-installed @visualize' } }
  }, response);
  assert.equal(response.statusCode, 202);
  assert.equal(chat.messages[0].role, 'user');
  assert.match(chat.messages[0].content, /Redis/);
  assert.doesNotMatch(chat.messages[0].content, /^\s*[\[{]/);
  assert.equal(chat.messages[0].interaction.title, 'Choose a cache');
  assert.equal(chat.messages[0].interaction.answers[0].value.label, 'Redis');
  assert.match(sent[0].prompt, /Redis/);
  assert.doesNotMatch(sent[0].prompt, /\[panel mention directives parsed from explicit @mentions\]/);
  assert.equal(chat.activities.at(-1).kind, 'visualization_interaction_result');
});

test('interactive form can send and save one submission', async () => {
  const chat = {
    id: 'g'.repeat(24),
    title: 'Chat baru',
    messages: [],
    activities: [{
      kind: 'visualization',
      id: 'viz-combined',
      spec: {
        title: 'Decision',
        elements: [{
          type: 'form',
          id: 'choice',
          fields: [{ id: 'answer', type: 'text', label: 'Decision', required: true, maxLength: 80 }],
          buttons: [{ id: 'both', label: 'Kirim dan simpan', action: 'send_and_save' }]
        }]
      }
    }],
    running: false
  };
  let saved;
  let sent;
  const routes = createRouteHarness(chat, {
    session: { async send(payload) { sent = payload; } },
    indexDatabase: {
      async put(chatId, key, value) { saved = { chatId, key, value: JSON.parse(value) }; },
      async remove() {}
    }
  });
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(value) { this.value = value; }
  };
  await routes.get('POST /api/copilot/chats/:id/visualizations/:visualizationId/interactions/:formId/submit')({
    params: { id: chat.id, visualizationId: 'viz-combined', formId: 'choice' },
    body: { buttonId: 'both', values: { answer: 'keep it simple' } }
  }, response);

  assert.equal(saved.chatId, chat.id);
  assert.equal(saved.value.answers[0].value, 'keep it simple');
  assert.match(sent.prompt, /keep it simple/);
  assert.equal(response.statusCode, 202);
  assert.equal(response.value.result.recordKey, saved.key);
  assert.equal(chat.messages.length, 1);
});

test('visualization asset tickets are scoped to declared files and mark only media inline', async t => {
  const directory = await fs.mkdtemp('/tmp/copilot-visualization-assets-');
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const downloadPath = path.join(directory, 'report.pdf');
  const localMediaPath = path.join(directory, 'local.png');
  const cachedPath = path.join(directory, 'cached.png');
  await Promise.all([
    fs.writeFile(downloadPath, 'report'),
    fs.writeFile(localMediaPath, 'local image'),
    fs.writeFile(cachedPath, 'cached image')
  ]);
  const chat = {
    id: 'c'.repeat(24),
    activities: [{
      kind: 'visualization',
      id: 'viz-assets',
      spec: {
        elements: [
          { type: 'download', assetId: 'd'.repeat(32), filePath: downloadPath },
          { type: 'media', assetId: 'e'.repeat(32), assetSource: 'local', filePath: localMediaPath, mediaType: 'image/png' },
          { type: 'media', assetId: 'f'.repeat(32), assetSource: 'cache', mediaType: 'image/png', url: 'https://cdn.example/image.png' }
        ]
      }
    }]
  };
  const tickets = new Map();
  const routes = createRouteHarness(chat, {
    tickets,
    TICKET_MS: 60000,
    guard: async value => {
      if ([downloadPath, localMediaPath].includes(value)) return value;
      throw new HttpError(403, 'di luar scope');
    },
    mediaStore: {
      async getAsset(chatId, assetId) {
        assert.equal(chatId, chat.id);
        assert.equal(assetId, 'f'.repeat(32));
        return { filePath: cachedPath, contentType: 'image/png' };
      }
    }
  });
  for (const [assetId, inline] of [
    ['d'.repeat(32), false],
    ['e'.repeat(32), true],
    ['f'.repeat(32), true]
  ]) {
    let response;
    await routes.get('POST /api/copilot/chats/:id/visualizations/:visualizationId/assets/:assetId/ticket')({
      params: { id: chat.id, visualizationId: 'viz-assets', assetId },
      body: {}
    }, { json(value) { response = value; } });
    assert.match(response.url, /^\/dl\/[a-f0-9]{32}$/);
    assert.equal(tickets.get(response.url.slice('/dl/'.length)).inline, inline);
  }
  const history = {};
  await routes.get('GET /api/copilot/chats/:id')({
    params: { id: chat.id }
  }, { json(value) { history.value = value; } });
  const publicAssets = history.value.activities[0].spec.elements;
  assert.equal(publicAssets[0].filePath, undefined);
  assert.equal(publicAssets[1].filePath, undefined);
  assert.equal(publicAssets[2].filePath, undefined);
  assert.equal(publicAssets[2].url, undefined);
});
