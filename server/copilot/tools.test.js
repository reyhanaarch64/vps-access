'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createCopilotTools, normalizeChatTitle, normalizeVisualization, searchMcpTools } = require('./tools');

const sampleVisualization = {
  title: 'VPS Monitor',
  icon: 'monitoring',
  elements: [
    { type: 'metric', id: 'cpu', label: 'CPU', value: '42%', icon: 'speed', tone: 'success' },
    { type: 'progress', label: 'RAM', value: 68, max: 100, unit: '%' },
    { type: 'status', label: 'nginx', value: 'running', icon: 'dns', tone: 'success' },
    { type: 'chart', title: 'Resource usage', labels: ['CPU', 'RAM'], values: [42, 68] },
    { type: 'range', label: 'CPU usage', value: 42, min: 0, max: 100, step: 1, unit: '%', target: 'cpu' }
  ]
};

test('chat titles allow Unicode words, spaces, and emoji but reject punctuation and long titles', () => {
  assert.equal(normalizeChatTitle('  API   Design 🚀 '), 'API Design 🚀');
  assert.equal(normalizeChatTitle('Kotlin ٢ 👨‍👩‍👧‍👦'), 'Kotlin ٢ 👨‍👩‍👧‍👦');
  assert.equal(normalizeChatTitle('Region 🇮🇩 1️⃣'), 'Region 🇮🇩 1️⃣');
  assert.equal(normalizeChatTitle('Copyright ©️'), 'Copyright ©️');
  assert.throws(() => normalizeChatTitle('API: Design'), /huruf, angka, spasi, dan emoji/);
  assert.throws(() => normalizeChatTitle('Copyright ©'), /huruf, angka, spasi, dan emoji/);
  assert.throws(() => normalizeChatTitle('a'.repeat(65)), /maksimal 64/);
});

test('set_title persists a new title once and is omitted after it is set', () => {
  const saved = [];
  const events = [];
  const chat = { title: 'Chat baru', titleSet: false, updatedAt: 1 };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {}, MAX_COMMAND: 2000, files: {}, runCommand() {}, guard() {},
    store: {}, saveStore: () => saved.push(chat.title), emit: (...args) => events.push(args)
  });
  const tool = copilotTools(chat).find(item => item.name === 'set_title');
  assert.ok(tool);
  assert.deepEqual(JSON.parse(tool.handler({ title: 'API  Design 🚀' })), {
    title: 'API Design 🚀',
    set: true
  });
  assert.equal(chat.title, 'API Design 🚀');
  assert.equal(chat.titleSet, true);
  assert.deepEqual(saved, ['API Design 🚀']);
  assert.equal(events[0][1], 'title_updated');
  assert.equal(copilotTools(chat).some(item => item.name === 'set_title'), false);
  assert.throws(() => tool.handler({ title: 'Another title' }), /sudah ditetapkan/);
  assert.equal(saved.length, 1);
});

test('set_title rolls back its state when the title cannot be persisted', () => {
  const chat = { title: 'Chat baru', titleSet: false, updatedAt: 1 };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {}, MAX_COMMAND: 2000, files: {}, runCommand() {}, guard() {},
    store: {}, saveStore() { throw new Error('disk penuh'); }, emit() {}
  });
  const tool = copilotTools(chat).find(item => item.name === 'set_title');
  assert.throws(() => tool.handler({ title: 'API Design 🚀' }), /disk penuh/);
  assert.equal(chat.title, 'Chat baru');
  assert.equal(chat.titleSet, false);
  assert.equal(chat.updatedAt, 1);
});

test('finds MCP tools by approximate name across connectors and can restrict the search', () => {
  const servers = [
    { name: 'mail-a', tools: [{ name: 'mail.send', description: 'Send an email', readOnlyHint: false }] },
    { name: 'mail-b', tools: [{ name: 'mail.search', description: 'Search messages' }] },
    { name: 'calendar', tools: [{ name: 'event.create', description: 'Create a calendar event' }] }
  ];
  const matches = searchMcpTools('mail.sned', servers);
  assert.equal(matches[0].serverName, 'mail-a');
  assert.equal(matches[0].toolName, 'mail.send');
  assert.deepEqual(searchMcpTools('mail.send', servers, 'mail-b').map(tool => tool.toolName), ['mail.search']);
  assert.deepEqual(searchMcpTools('unknown-operation', servers), []);
  assert.throws(() => searchMcpTools('mcp tools', servers), /terlalu umum/);
  assert.throws(() => searchMcpTools('mail.send', servers, ''), /nama konektor/);
});

test('find_mcp_tools returns connector and exact tool metadata without calling MCP', () => {
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {},
    MAX_COMMAND: 2000,
    files: {},
    runCommand() {},
    guard() {},
    store: {
      mcpServers: [{
        name: 'mail',
        status: 'connected',
        tools: [{ name: 'mail.send', description: 'Send a message', requireApproval: true }]
      }]
    },
    saveStore() {},
    emit() {}
  });
  const tool = copilotTools({}).find(item => item.name === 'find_mcp_tools');
  assert.ok(tool);
  assert.deepEqual(JSON.parse(tool.handler({ query: 'mail.send' })), {
    matches: [{
      serverName: 'mail',
      serverStatus: 'connected',
      toolName: 'mail.send',
      description: 'Send a message',
      readOnlyHint: false,
      requireApproval: true
    }]
  });
});

test('web_search saves visited source pills and returns fetched text to the model', async () => {
  const events = [];
  let saved = 0;
  const chat = { activeTurnId: 'turn-web', activities: [] };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {},
    MAX_COMMAND: 2000,
    files: {},
    runCommand() {},
    guard() {},
    store: {},
    saveStore() { saved++; },
    emit: (...args) => events.push(args),
    webSearch: {
      async search(query) {
        return {
          query,
          sources: [{ url: 'https://example.com/news', host: 'example.com', title: 'News', favicon: '' }],
          pages: [{ url: 'https://example.com/news', title: 'News', description: '', text: 'Article text' }]
        };
      }
    }
  });
  const tool = copilotTools(chat).find(item => item.name === 'web_search');
  assert.ok(tool);
  const output = JSON.parse(await tool.handler({ query: 'latest news' }, { toolCallId: 'web-1' }));
  assert.equal(output.query, 'latest news');
  assert.equal(output.pages[0].text, 'Article text');
  assert.equal(saved, 1);
  assert.equal(chat.activities[0].kind, 'web_search');
  assert.equal(chat.activities[0].turnId, 'turn-web');
  assert.equal(chat.activities[0].query, 'latest news');
  assert.equal(chat.activities[0].success, true);
  assert.equal(events[0][1], 'web_sources');
  assert.equal(events[0][2].sources[0].host, 'example.com');
});

test('normalizes only supported visualization elements, tones, and icons', () => {
  const result = normalizeVisualization(sampleVisualization);
  assert.equal(result.title, 'VPS Monitor');
  assert.equal(result.elements[1].tone, 'accent');
  assert.equal(result.elements[0].icon, 'speed');
  assert.equal(result.elements[4].target, 'cpu');
  assert.deepEqual(normalizeVisualization({
    title: 'Layout',
    elements: [{ type: 'icon', icon: 'analytics', text: 'Live' }, { type: 'divider' }]
  }).elements, [
    { type: 'icon', icon: 'analytics', text: 'Live' },
    { type: 'divider' }
  ]);
  assert.throws(() => normalizeVisualization({
    title: 'Layout',
    elements: [{ type: 'icon' }]
  }), /wajib diisi/);
  assert.throws(() => normalizeVisualization({
    ...sampleVisualization,
    elements: [{ type: 'html', text: '<script>bad()</script>' }]
  }), /tipe elemen/);
  assert.throws(() => normalizeVisualization({
    ...sampleVisualization,
    icon: 'javascript<script>'
  }), /nama icon visualisasi/);
  assert.throws(() => normalizeVisualization({
    ...sampleVisualization,
    elements: [{ type: 'range', label: 'Range', value: 10, min: 20, max: 10, step: 1 }]
  }), /visualisasi tidak valid/);
  assert.throws(() => normalizeVisualization({
    ...sampleVisualization,
    elements: Array(25).fill(sampleVisualization.elements[0])
  }), /terlalu besar/);
  assert.throws(() => normalizeVisualization({
    ...sampleVisualization,
    elements: [{ type: 'range', label: 'Range', value: 10, min: 0, max: 20, step: 1, target: 'missing' }]
  }), /target kontrol/);
});

test('normalizes inline font icons, motion, pie charts, batch essay quizzes, and button actions', () => {
  const result = normalizeVisualization({
    title: 'Interactive demo',
    elements: [
      { type: 'rich_text', id: 'intro', animation: 'glow', parts: [
        { type: 'text', text: 'Ready ' },
        { type: 'icon', icon: 'rocket_launch' }
      ] },
      { type: 'pie', id: 'share', title: 'Usage', labels: ['A', 'B'], values: [60, 40] },
      {
        type: 'quiz',
        id: 'q1',
        questions: [
          {
            id: 'addition',
            type: 'choice',
            question: '2 + 2?',
            options: [{ id: 'a', label: '3' }, { id: 'b', label: '4' }],
            answer: 'b',
            explanation: 'Basic arithmetic.'
          },
          {
            id: 'explain',
            type: 'essay',
            question: 'Explain your reasoning.',
            rubric: 'Explain the addition correctly.',
            expectedAnswer: '2 + 2 equals 4.'
          }
        ]
      },
      { type: 'button', label: 'show intro', action: 'toggle', target: 'intro', animation: 'bounce' }
    ]
  });
  assert.equal(result.elements[0].parts[1].icon, 'rocket_launch');
  assert.equal(result.elements[0].animation, 'glow');
  assert.deepEqual(result.elements[1].values, [60, 40]);
  assert.equal(result.elements[2].questions.length, 2);
  assert.equal(result.elements[2].questions[0].answer, 'b');
  assert.equal(result.elements[2].questions[1].rubric, 'Explain the addition correctly.');
  assert.equal(result.elements[3].target, 'intro');
  assert.equal(normalizeVisualization({
    title: 'Markdown',
    elements: [{ type: 'text', text: '**safe**', markdown: true }]
  }).elements[0].markdown, true);
  assert.throws(() => normalizeVisualization({
    title: 'Invalid motion',
    elements: [{ type: 'motion', animation: 'javascript', text: 'x' }]
  }), /animasi visualisasi/);
  assert.throws(() => normalizeVisualization({
    title: 'Invalid quiz',
    elements: [{
      type: 'quiz', id: 'q1', question: 'Q?',
      options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
      answer: 'missing'
    }]
  }), /jawaban quiz/);
});

test('normalizes interactive forms with bounded fields and built-in actions', () => {
  const form = normalizeVisualization({
    title: 'Architecture decision',
    elements: [{
      type: 'form',
      id: 'decision',
      title: 'Database',
      description: 'Pilih database dan jelaskan alasannya.',
      fields: [
        {
          id: 'engine',
          type: 'single_choice',
          label: 'Database',
          options: [{ id: 'pg', label: 'PostgreSQL' }, { id: 'sqlite', label: 'SQLite' }]
        },
        {
          id: 'features',
          type: 'multiple_choice',
          label: 'Fitur yang dibutuhkan',
          required: false,
          options: [{ id: 'fts', label: 'Full-text search' }, { id: 'json', label: 'JSON' }]
        },
        { id: 'reason', type: 'textarea', label: 'Alasan', required: false, maxLength: 500 }
      ],
      buttons: [
        { id: 'send', label: 'Kirim ke chat', action: 'send_to_chat' },
        { id: 'save', label: 'Simpan saja', action: 'save_to_index' },
        { id: 'reset', label: 'Reset', action: 'reset' }
      ]
    }]
  });
  assert.deepEqual(form.elements[0].fields.map(field => field.type),
    ['single_choice', 'multiple_choice', 'textarea']);
  assert.equal(form.elements[0].fields[1].required, false);
  assert.equal(form.elements[0].fields[2].maxLength, 500);
  assert.equal(form.elements[0].buttons[1].action, 'save_to_index');
  assert.throws(() => normalizeVisualization({
    title: 'Invalid interaction',
    elements: [{
      type: 'form',
      id: 'decision',
      fields: [{ id: 'answer', type: 'text', label: 'Answer' }],
      buttons: [{ id: 'run', label: 'Run code', action: 'run_javascript' }]
    }]
  }), /aksi tombol form/);
});

test('normalizes bounded Mermaid diagrams for inline visualization rendering', () => {
  const code = 'flowchart TD\n  A[Start] --> B[Done]';
  const result = normalizeVisualization({
    title: 'Workflow',
    elements: [{ type: 'diagram', id: 'workflow', code }]
  });
  assert.deepEqual(result.elements[0], {
    type: 'diagram',
    id: 'workflow',
    syntax: 'mermaid',
    code
  });
  assert.throws(() => normalizeVisualization({
    title: 'Missing source',
    elements: [{ type: 'diagram' }]
  }), /kode diagram/);
  assert.throws(() => normalizeVisualization({
    title: 'Large source',
    elements: [{ type: 'diagram', code: 'x'.repeat(12001) }]
  }), /kode diagram/);
  assert.throws(() => normalizeVisualization({
    title: 'Complex source',
    elements: [{ type: 'diagram', code: Array(202).fill('A').join('\n') }]
  }), /terlalu kompleks/);
});

test('normalizes SVG source and bounded isolated HTML previews', () => {
  const svg = '<svg viewBox="0 0 100 50"><circle cx="25" cy="25" r="20"/></svg>';
  const html = '<main><button>run</button></main>';
  const result = normalizeVisualization({
    title: 'Custom previews',
    elements: [
      { type: 'svg', code: svg },
      { type: 'html_render', html },
      { type: 'html_render', html, height: 480 }
    ]
  });
  assert.deepEqual(result.elements, [
    { type: 'svg', code: svg },
    { type: 'html_render', html, height: 320 },
    { type: 'html_render', html, height: 480 }
  ]);
  assert.throws(() => normalizeVisualization({
    title: 'Missing SVG',
    elements: [{ type: 'svg' }]
  }), /kode SVG/);
  assert.throws(() => normalizeVisualization({
    title: 'Large SVG',
    elements: [{ type: 'svg', code: 'x'.repeat(16001) }]
  }), /kode SVG/);
  assert.throws(() => normalizeVisualization({
    title: 'Missing HTML',
    elements: [{ type: 'html_render' }]
  }), /kode HTML/);
  assert.throws(() => normalizeVisualization({
    title: 'Large HTML',
    elements: [{ type: 'html_render', html: 'x'.repeat(24001) }]
  }), /kode HTML/);
  assert.throws(() => normalizeVisualization({
    title: 'Oversized HTML preview',
    elements: [{ type: 'html_render', html, height: 521 }]
  }), /tinggi preview/);
});

test('normalizes scoped downloads and public HTTPS media sources', () => {
  const result = normalizeVisualization({
    title: 'Assets',
    elements: [
      { type: 'download', label: 'download report', path: '/srv/report.pdf' },
      { type: 'media', sourceType: 'file', path: '/srv/image.png', alt: 'sample', fit: 'cover', mode: 'wallpaper', overlayText: 'hello' },
      { type: 'media', sourceType: 'url', url: 'https://cdn.example/image.png', height: 240 }
    ]
  });
  assert.equal(result.elements[0].path, '/srv/report.pdf');
  assert.equal(result.elements[1].fit, 'cover');
  assert.equal(result.elements[1].mode, 'wallpaper');
  assert.equal(result.elements[1].overlayText, 'hello');
  assert.equal(result.elements[2].url, 'https://cdn.example/image.png');
  assert.throws(() => normalizeVisualization({
    title: 'Invalid path',
    elements: [{ type: 'download', label: 'download', path: 'report.pdf' }]
  }), /path unduhan harus absolut/);
  assert.throws(() => normalizeVisualization({
    title: 'Invalid URL',
    elements: [{ type: 'media', sourceType: 'url', url: 'http://cdn.example/image.png' }]
  }), /HTTPS/);
});

test('index_database tools read and write records scoped to the current chat', async () => {
  const calls = [];
  const database = {
    async put(...args) { calls.push(['put', ...args]); return { key: args[1], usedBytes: 16 }; },
    async get(...args) { calls.push(['get', ...args]); return { key: args[1], content: 'saved text' }; },
    async list(...args) { calls.push(['list', ...args]); return { entries: [] }; },
    async search(...args) { calls.push(['search', ...args]); return { matches: [] }; },
    async remove(...args) { calls.push(['delete', ...args]); return { deleted: true }; }
  };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {}, MAX_COMMAND: 2000, files: {}, runCommand() {}, guard() {},
    store: {}, saveStore() {}, emit() {}, indexDatabase: database
  });
  const tool = copilotTools({ id: 'a'.repeat(24) }).find(item => item.name === 'index_database');
  await tool.handler({ operation: 'put', key: 'quiz/latest', value: 'saved text' });
  await tool.handler({ operation: 'get', key: 'quiz/latest' });
  assert.equal(calls[0][1], 'a'.repeat(24));
  assert.equal(calls[1][1], 'a'.repeat(24));
  assert.equal(JSON.parse(await tool.handler({ operation: 'get', key: 'quiz/latest' })).content, 'saved text');
});

test('copilot_memory tool manages shared user memories without exposing saved text in activity args', async () => {
  const calls = [];
  const memory = {
    async put(...args) { calls.push(['put', ...args]); return { key: args[0], usedBytes: 40 }; },
    async get(...args) { calls.push(['get', ...args]); return { key: args[0], content: 'saved preference' }; },
    async list(...args) { calls.push(['list', ...args]); return { entries: [] }; },
    async search(...args) { calls.push(['search', ...args]); return { matches: [] }; },
    async remove(...args) { calls.push(['delete', ...args]); return { deleted: true }; }
  };
  const { cleanDisplayArgs, copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {}, MAX_COMMAND: 2000, files: {}, runCommand() {}, guard() {},
    store: {}, saveStore() {}, emit() {}, copilotMemory: memory
  });
  const tool = copilotTools({}).find(item => item.name === 'copilot_memory');
  await tool.handler({ operation: 'put', key: 'preference/language', value: 'use Bahasa Indonesia' });
  await tool.handler({ operation: 'search', query: 'language' });
  await tool.handler({ operation: 'get', key: 'preference/language' });
  await tool.handler({ operation: 'delete', key: 'preference/language' });
  assert.deepEqual(calls.map(call => call[0]), ['put', 'search', 'get', 'delete']);
  assert.equal(calls[0][1], 'preference/language');
  assert.equal(Object.hasOwn(cleanDisplayArgs('copilot_memory', {
    operation: 'put', key: 'preference/language', value: 'private value'
  }), 'value'), false);
});

test('uploaded file tools list, read, extract, and delete by opaque file id', async () => {
  const calls = [];
  const fileStore = {
    list(options) { calls.push(['list', options]); return { files: [{ id: 'a'.repeat(32) }] }; },
    async readText(id) { calls.push(['read', id]); return JSON.stringify({ id, content: 'hello' }); },
    async extractArchive(id, destination) { calls.push(['extract', id, destination]); return '{"ok":true}'; },
    async remove(id) { calls.push(['remove', id]); return '{"ok":true}'; }
  };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {}, MAX_COMMAND: 2000, files: {}, runCommand() {}, guard() {},
    store: {}, saveStore() {}, emit() {}, fileStore
  });
  const tools = copilotTools({});
  assert.deepEqual(tools.filter(tool => tool.name.includes('uploaded')).map(tool => tool.name), [
    'list_uploaded_files', 'read_uploaded_text', 'extract_uploaded_archive', 'delete_uploaded_file'
  ]);
  assert.deepEqual(JSON.parse(await tools.find(tool => tool.name === 'list_uploaded_files')
    .handler({ category: 'text' })), { files: [{ id: 'a'.repeat(32) }] });
  assert.equal(JSON.parse(await tools.find(tool => tool.name === 'read_uploaded_text')
    .handler({ id: 'a'.repeat(32) })).content, 'hello');
  await tools.find(tool => tool.name === 'extract_uploaded_archive')
    .handler({ id: 'b'.repeat(32), destination: '/root' });
  await tools.find(tool => tool.name === 'delete_uploaded_file').handler({ id: 'c'.repeat(32) });
  assert.deepEqual(calls, [
    ['list', { category: 'text' }],
    ['read', 'a'.repeat(32)],
    ['extract', 'b'.repeat(32), '/root'],
    ['remove', 'c'.repeat(32)]
  ]);
});

test('render_visualization emits and persists a bounded native component spec', async () => {
  const events = [];
  let saved = 0;
  const chat = { activeTurnId: 'turn-1', activities: [] };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {},
    MAX_COMMAND: 2000,
    files: {},
    runCommand() {},
    guard() {},
    store: {},
    saveStore() { saved++; },
    emit: (...args) => events.push(args)
  });
  const tool = copilotTools(chat).find(item => item.name === 'render_visualization');
  assert.ok(tool);
  const elementTypes = tool.parameters.properties.elements.items.properties.type.enum;
  assert.ok(elementTypes.includes('form'));
  assert.ok(!elementTypes.includes('quiz'));

  const output = await tool.handler(sampleVisualization, { toolCallId: 'viz-1' });
  assert.deepEqual(JSON.parse(output), { rendered: true });
  assert.equal(saved, 1);
  assert.equal(chat.activities[0].kind, 'visualization');
  assert.equal(chat.activities[0].turnId, 'turn-1');
  assert.equal(events[0][1], 'visualization');
  assert.equal(events[0][2].id, 'viz-1');
  assert.deepEqual(events[0][2].spec, normalizeVisualization(sampleVisualization));
});

test('visualization events hide quiz answer keys while server activity keeps them', async () => {
  const events = [];
  const chat = { activities: [] };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {}, MAX_COMMAND: 2000, files: {}, runCommand() {}, guard() {},
    store: {}, saveStore() {}, emit: (...args) => events.push(args)
  });
  const tool = copilotTools(chat).find(item => item.name === 'render_visualization');
  await tool.handler({
    title: 'Quiz',
    elements: [{
      type: 'quiz',
      id: 'quiz-1',
      questions: [{
        id: 'q1',
        type: 'essay',
        question: 'explain',
        rubric: 'mentions cause',
        expectedAnswer: 'because',
        points: 2
      }]
    }]
  }, { toolCallId: 'viz-private' });
  assert.equal(chat.activities[0].spec.elements[0].questions[0].rubric, 'mentions cause');
  assert.equal(events[0][2].spec.elements[0].questions[0].rubric, undefined);
  assert.equal(events[0][2].spec.elements[0].questions[0].expectedAnswer, undefined);
});

test('render_visualization resolves local files and caches remote media without exposing their paths', async () => {
  const events = [];
  const chat = { id: 'a'.repeat(24), activities: [] };
  const files = {
    async checkedFile(input) { return { path: input, size: 10 }; }
  };
  const mediaStore = {
    async importRemote() {
      return {
        assetId: 'b'.repeat(32),
        filePath: '/private/copilot-media/image.png',
        contentType: 'image/png',
        bytes: 10
      };
    },
    async removeAsset() {}
  };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {}, MAX_COMMAND: 2000, files, runCommand() {}, guard() {},
    store: {}, saveStore() {}, emit: (...args) => events.push(args), mediaStore
  });
  const tool = copilotTools(chat).find(item => item.name === 'render_visualization');
  await tool.handler({
    title: 'Assets',
    elements: [
      { type: 'download', label: 'get report', path: '/safe/report.pdf' },
      { type: 'media', sourceType: 'file', path: '/safe/local.png' },
      { type: 'media', sourceType: 'url', url: 'https://cdn.example/image.png' }
    ]
  }, { toolCallId: 'viz-assets' });
  assert.equal(chat.activities[0].spec.elements[0].filePath, '/safe/report.pdf');
  assert.equal(chat.activities[0].spec.elements[1].mediaType, 'image/png');
  assert.equal(chat.activities[0].spec.elements[2].assetSource, 'cache');
  assert.equal(events[0][2].spec.elements[0].filePath, undefined);
  assert.equal(events[0][2].spec.elements[1].filePath, undefined);
  assert.equal(events[0][2].spec.elements[2].url, undefined);
});

test('render_visualization removes newly cached media if activity persistence fails', async () => {
  const removed = [];
  const chat = { id: 'c'.repeat(24), activities: [] };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {}, MAX_COMMAND: 2000, files: {}, runCommand() {}, guard() {},
    store: {}, saveStore() { throw new Error('disk full'); }, emit() {},
    mediaStore: {
      async importRemote() { return { assetId: 'd'.repeat(32), contentType: 'image/png' }; },
      async removeAsset(...args) { removed.push(args); }
    }
  });
  const tool = copilotTools(chat).find(item => item.name === 'render_visualization');
  await assert.rejects(tool.handler({
    title: 'Remote',
    elements: [{ type: 'media', sourceType: 'url', url: 'https://cdn.example/image.png' }]
  }, { toolCallId: 'viz-remote-fail' }), /disk full/);
  assert.deepEqual(removed, [[chat.id, 'd'.repeat(32)]]);
  assert.deepEqual(chat.activities, []);
});

test('render_visualization rolls back when persisting its activity fails', async () => {
  const events = [];
  const chat = { activeTurnId: 'turn-1', activities: [], updatedAt: 123 };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: {},
    MAX_COMMAND: 2000,
    files: {},
    runCommand() {},
    guard() {},
    store: {},
    saveStore() { throw new Error('disk full'); },
    emit: (...args) => events.push(args)
  });
  const tool = copilotTools(chat).find(item => item.name === 'render_visualization');
  await assert.rejects(tool.handler(sampleVisualization, { toolCallId: 'viz-fail' }), /disk full/);
  assert.deepEqual(chat.activities, []);
  assert.equal(chat.updatedAt, 123);
  assert.equal(events.length, 0);
});

test('run_safe_command exposes enabled fixed profiles and run_command still requires approval', async () => {
  const commandCalls = [];
  const commands = {
    git_status: { program: 'git', args: ['status', '--short'], profile: 'inspection' },
    node_test: { program: 'node', args: ['--test'], profile: 'checks' }
  };
  const store = { settings: { autoCommandProfiles: ['checks'], approvalMode: 'manual' } };
  const { copilotTools } = createCopilotTools({
    SAFE_COMMANDS: commands,
    MAX_COMMAND: 2000,
    files: { async checkedDirectory(value) { return value || '/scope'; } },
    async runCommand(_chat, options) {
      commandCalls.push(options);
      return 'finished';
    },
    guard() {},
    store,
    saveStore() {},
    emit() {}
  });
  const tools = copilotTools({});
  const safeCommand = tools.find(item => item.name === 'run_safe_command');
  const shellCommand = tools.find(item => item.name === 'run_command');

  assert.deepEqual(safeCommand.parameters.properties.action.enum, ['node_test']);
  await assert.rejects(
    safeCommand.handler({ action: 'git_status', cwd: '/scope/project' }),
    /profilnya tidak aktif/
  );
  assert.equal(await safeCommand.handler(
    { action: 'node_test', cwd: '/scope/project' },
    { toolCallId: 'test-1' }
  ), 'finished');
  assert.deepEqual(commandCalls[0], {
    command: 'node --test',
    program: 'node',
    args: ['--test'],
    cwd: '/scope/project',
    needsApproval: false
  });

  await shellCommand.handler(
    { command: 'git status', cwd: '/scope/project' },
    { toolCallId: 'shell-1' }
  );
  assert.equal(commandCalls[1].needsApproval, true);

  store.settings.approvalMode = 'allowAll';
  await shellCommand.handler(
    { command: 'git status', cwd: '/scope/project' },
    { toolCallId: 'shell-2' }
  );
  assert.equal(commandCalls[2].needsApproval, false);
});
