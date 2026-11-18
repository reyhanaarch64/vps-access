'use strict';

const {
  MAX_MCP_SERVERS,
  discoverMcpTools,
  publicMcpServer,
  redactMcpError,
  validateMcpServer
} = require('../mcp');

function registerCopilotMcpRoutes(app, deps) {
  const {
    wrap, HttpError, store, saveStore, requireAuthenticatedClient,
    beginSessionConfigChange, invalidateSessions
  } = deps;

  app.get('/api/copilot/mcp/servers', wrap(async (req, res) => {
    res.json({ servers: store.mcpServers.map(publicMcpServer) });
  }));

  app.post('/api/copilot/mcp/servers', wrap(async (req, res) => {
    const config = validateMcpServer(req.body, HttpError);
    const release = beginSessionConfigChange();
    try {
      if (store.mcpServers.some(server => server.name === config.name)) {
        throw new HttpError(409, 'nama server MCP sudah digunakan');
      }
      if (store.mcpServers.length >= MAX_MCP_SERVERS) {
        throw new HttpError(413, 'maksimal ' + MAX_MCP_SERVERS + ' server MCP');
      }

      const copilot = await requireAuthenticatedClient();
      let tools;
      try {
        tools = await discoverMcpTools(copilot, config);
      } catch (error) {
        throw new HttpError(502, 'MCP gagal tersambung: ' + redactMcpError(error, config.headers));
      }
      await invalidateSessions();
      const server = { ...config, tools, status: 'connected', lastError: '' };
      const previous = store.mcpServers;
      store.mcpServers = [server, ...previous];
      try { saveStore(); }
      catch (error) {
        store.mcpServers = previous;
        throw error;
      }
      res.status(201).json({ server: publicMcpServer(server) });
    } finally {
      release();
    }
  }));

  app.delete('/api/copilot/mcp/servers/:name', wrap(async (req, res) => {
    const release = beginSessionConfigChange();
    try {
      const previous = store.mcpServers;
      const next = previous.filter(server => server.name !== req.params.name);
      if (next.length === previous.length) throw new HttpError(404, 'server MCP tidak ditemukan');
      await invalidateSessions();
      store.mcpServers = next;
      try { saveStore(); }
      catch (error) {
        store.mcpServers = previous;
        throw error;
      }
      res.json({ ok: true });
    } finally {
      release();
    }
  }));

  app.put('/api/copilot/mcp/servers/:name/tool-policy', wrap(async (req, res) => {
    const release = beginSessionConfigChange();
    try {
      const { toolName, requireApproval } = req.body || {};
      if (typeof toolName !== 'string' || typeof requireApproval !== 'boolean') {
        throw new HttpError(400, 'nama tool dan kebijakan izin tidak valid');
      }
      const server = store.mcpServers.find(item => item.name === req.params.name);
      if (!server) throw new HttpError(404, 'server MCP tidak ditemukan');
      const tool = server.tools.find(item => item.name === toolName);
      if (!tool) throw new HttpError(404, 'tool MCP tidak ditemukan; sambungkan ulang server untuk memperbarui daftar tools');
      await invalidateSessions();
      const previous = tool.requireApproval;
      tool.requireApproval = requireApproval;
      try { saveStore(); }
      catch (error) {
        tool.requireApproval = previous;
        throw error;
      }
      res.json({ ok: true, requireApproval });
    } finally {
      release();
    }
  }));
}

module.exports = registerCopilotMcpRoutes;
