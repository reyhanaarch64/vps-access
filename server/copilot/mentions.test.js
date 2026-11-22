'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildCopilotPrompt, parseCopilotMentions } = require('./mentions');

const servers = [{ name: 'mail', tools: [] }, { name: 'calendar', tools: [] }];

test('parses explicit visualization and MCP connector mentions', () => {
  const directives = parseCopilotMentions(
    'Ringkas datanya @visualize @search pakai @mcp/mail dan @mcp/CALENDAR',
    servers
  );
  assert.deepEqual(directives, {
    visualize: true, search: true, memory: false, mcpServers: ['mail', 'calendar']
  });
});

test('rejects unknown and ambiguous connector mentions', () => {
  assert.throws(() => parseCopilotMentions('@mcp/drive cari file', servers), /tidak ditemukan/);
  assert.throws(() => parseCopilotMentions('@mcp/MaIl kirim pesan', [
    ...servers,
    { name: 'MAIL', tools: [] },
    { name: 'Mail', tools: [] }
  ]), /ambigu/);
  assert.deepEqual(parseCopilotMentions('@mcp/mail', [
    ...servers,
    { name: 'MAIL', tools: [] }
  ]).mcpServers, ['mail']);
});

test('adds follow-up formatting and parsed directives to the model prompt', () => {
  const message = 'Lihat penggunaan CPU @visualize @mcp/metrics';
  const directives = parseCopilotMentions(message, [{ name: 'metrics', tools: [] }]);
  const prompt = buildCopilotPrompt(message, directives);
  assert.match(prompt, /2 or 3 concise, specific follow-up questions/);
  assert.match(prompt, /<!-- copilot-followups:/);
  assert.match(prompt, /"requireVisualization":true/);
  assert.match(prompt, /"requireSearch":false/);
  assert.match(prompt, /"restrictMcpServers":\["metrics"\]/);
  assert.ok(prompt.endsWith(message));
  const searchPrompt = buildCopilotPrompt('Cari kabar terbaru @search', parseCopilotMentions('Cari kabar terbaru @search', []));
  assert.match(searchPrompt, /"requireSearch":true/);
  const memoryPrompt = buildCopilotPrompt(
    '@memory cariin di memori tentang gw',
    parseCopilotMentions('@memory cariin di memori tentang gw', [])
  );
  assert.match(memoryPrompt, /"requireMemory":true/);
  const plainPrompt = buildCopilotPrompt('hello', {
    visualize: false, search: false, memory: false, mcpServers: []
  });
  assert.match(plainPrompt, /<!-- copilot-followups:/);
  assert.ok(plainPrompt.endsWith('User request:\nhello'));
});
