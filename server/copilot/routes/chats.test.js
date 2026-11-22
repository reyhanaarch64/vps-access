'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const registerCopilotChatRoutes = require('./chats');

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
    MAX_PROMPT: 12000,
    MAX_FILE: 1024 * 1024,
    path,
    fsp: fs,
    store: { chats: [chat] },
    createChatRecord: async () => chat,
    getChat: () => chat,
    approvals: new Map(),
    getClient: async () => ({}),
    sessions: new Map(),
    saveStore: options.saveStore || (() => {}),
    emit: (...args) => options.events && options.events.push(args),
    getSession: async () => ({}),
    crypto: require('node:crypto'),
    assertSessionConfigReady() {},
    indexDatabase: options.indexDatabase,
    mediaStore: options.mediaStore,
    tickets: options.tickets,
    TICKET_MS: options.TICKET_MS
  });
  return routes;
}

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
