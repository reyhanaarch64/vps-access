'use strict';

const MCP_MENTION_PATTERN = /@mcp\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})/g;

function parseCopilotMentions(message, servers) {
  const visualize = /@visualize\b/i.test(message);
  const search = /@search\b/i.test(message);
  const memory = /@memory\b/i.test(message);
  const mentionedNames = [...message.matchAll(MCP_MENTION_PATTERN)].map(match => match[1]);
  const mcpServers = [];
  for (const name of new Set(mentionedNames)) {
    const exact = servers.find(server => server.name === name);
    const matches = exact
      ? [exact]
      : servers.filter(server => server.name.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1) {
      throw new Error(matches.length
        ? `nama konektor MCP "${name}" ambigu; gunakan ejaan yang tepat`
        : `konektor MCP "${name}" tidak ditemukan`);
    }
    mcpServers.push(matches[0].name);
  }
  return { visualize, search, memory, mcpServers };
}

function buildCopilotPrompt(message, directives) {
  const prompt = [
    '[panel response instructions]',
    'When useful, end your answer with 2 or 3 concise, specific follow-up questions the user can ask next.',
    'Do not include follow-up questions when they would be repetitive or not useful.',
    'Put them only in this exact machine-readable HTML comment on the final line, with valid JSON strings:',
    '<!-- copilot-followups: ["question one", "question two"] -->',
    'Do not explain or repeat this format in the visible answer.',
  ];
  if (directives.visualize || directives.search || directives.memory || directives.mcpServers.length) {
    prompt.push(
      '',
      '[panel mention directives parsed from explicit @mentions]',
      JSON.stringify({
        requireVisualization: directives.visualize,
        requireSearch: directives.search,
        requireMemory: directives.memory,
        restrictMcpServers: directives.mcpServers
      })
    );
  }
  prompt.push(
    '',
    'User request:',
    message
  );
  return prompt.join('\n');
}

module.exports = { buildCopilotPrompt, parseCopilotMentions };
