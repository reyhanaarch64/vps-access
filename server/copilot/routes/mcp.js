'use strict';

const {
  MAX_MCP_SERVERS,
  createMcpOAuthSession,
  discoverMcpTools,
  publicMcpServer,
  redactMcpError,
  redactMcpOAuthError,
  validateMcpServer
} = require('../mcp');

const MCP_OAUTH_FLOW_TTL_MS = 10 * 60 * 1000;
const MCP_OAUTH_CALLBACK_PATH = '/copilot/mcp/oauth/callback';

function registerCopilotMcpRoutes(app, deps) {
  const {
    wrap, HttpError, store, saveStore, requireAuthenticatedClient,
    beginSessionConfigChange, invalidateSessions
  } = deps;
  const oauthFlows = new Map();
  const oauthStarts = new Set();

  async function closeOAuthFlow(flow) {
    clearTimeout(flow.timer);
    try { await flow.session.disconnect(); }
    catch (error) { console.error('[copilot] gagal memutus sesi OAuth MCP', error); }
    try { await flow.copilot.deleteSession(flow.sessionId); }
    catch (error) { console.error('[copilot] gagal menghapus sesi OAuth MCP', error); }
  }

  async function updateOAuthServer(serverName, status, tools, lastError = '') {
    const server = store.mcpServers.find(item => item.name === serverName);
    if (!server) return;
    const previous = { status: server.status, tools: server.tools, lastError: server.lastError };
    server.status = status;
    server.tools = tools;
    server.lastError = lastError;
    try { saveStore(); }
    catch (error) {
      Object.assign(server, previous);
      throw error;
    }
  }

  function hasOAuthFlow(serverName) {
    return oauthStarts.has(serverName) ||
      [...oauthFlows.values()].some(flow => flow.serverName === serverName);
  }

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

      const copilot = config.authType === 'oauth' ? null : await requireAuthenticatedClient();
      let tools = [];
      if (copilot) {
        try {
          tools = await discoverMcpTools(copilot, config);
        } catch (error) {
          throw new HttpError(502, 'MCP gagal tersambung: ' + redactMcpError(error, config.headers));
        }
      }
      await invalidateSessions();
      const server = {
        ...config, tools,
        status: config.authType === 'oauth' ? 'authorization_required' : 'connected',
        lastError: ''
      };
      const previous = store.mcpServers;
      store.mcpServers = [server, ...previous];
      try { saveStore(); }
      catch (error) {
        store.mcpServers = previous;
        throw error;
      }
      res.status(201).json({
        server: publicMcpServer(server),
        authorizationRequired: config.authType === 'oauth'
      });
    } finally {
      release();
    }
  }));

  app.post('/api/copilot/mcp/servers/:name/oauth/start', wrap(async (req, res) => {
    const server = store.mcpServers.find(item => item.name === req.params.name);
    if (!server) throw new HttpError(404, 'server MCP tidak ditemukan');
    if (server.authType !== 'oauth') throw new HttpError(409, 'konektor ini tidak memakai OAuth');
    if (hasOAuthFlow(server.name)) {
      throw new HttpError(409, 'login OAuth konektor ini sedang berlangsung');
    }
    const originHeader = req.get ? req.get('origin') : req.headers && req.headers.origin;
    let origin;
    try { origin = new URL(originHeader); }
    catch { throw new HttpError(400, 'origin HTTPS panel tidak tersedia untuk callback OAuth'); }
    if (origin.protocol !== 'https:' || origin.username || origin.password ||
        origin.pathname !== '/' || origin.search || origin.hash) {
      throw new HttpError(400, 'callback OAuth memerlukan origin panel HTTPS yang valid');
    }

    oauthStarts.add(server.name);
    let copilot;
    let session;
    let sessionId;
    let flow;
    try {
      copilot = await requireAuthenticatedClient();
      ({ session, sessionId } = await createMcpOAuthSession(copilot, server));
      if (!session.rpc || !session.rpc.mcp || !session.rpc.mcp.oauth ||
          typeof session.rpc.mcp.oauth.login !== 'function') {
        throw new Error('SDK/runtime Copilot tidak mendukung login OAuth MCP');
      }
      const redirectUri = new URL(MCP_OAUTH_CALLBACK_PATH, origin).toString();
      const login = await session.rpc.mcp.oauth.login({
        serverName: server.name,
        redirectUri,
        clientName: 'VPS Access',
        callbackSuccessMessage: 'Login berhasil. Kembali ke panel VPS Access.'
      });
      if (!store.mcpServers.includes(server)) {
        throw new Error('konfigurasi konektor MCP berubah saat login dimulai');
      }
      if (login.authorizationUrl) {
        let authorizationUrl;
        try { authorizationUrl = new URL(login.authorizationUrl); }
        catch { throw new Error('SDK mengembalikan URL authorization OAuth yang tidak valid'); }
        if (authorizationUrl.protocol !== 'https:' || authorizationUrl.username || authorizationUrl.password) {
          throw new Error('SDK mengembalikan URL authorization OAuth yang tidak aman');
        }
        if (typeof login.authorizationId !== 'string' || !login.authorizationId) {
          throw new Error('SDK tidak mengembalikan id callback OAuth');
        }
        if (oauthFlows.has(login.authorizationId)) {
          throw new Error('SDK mengembalikan id callback OAuth yang sedang dipakai');
        }
        flow = {
          copilot, session, sessionId, serverName: server.name,
          authorizationId: login.authorizationId, redirectUri, processing: false, timer: null
        };
        flow.timer = setTimeout(() => {
          if (oauthFlows.get(flow.authorizationId) !== flow) return;
          oauthFlows.delete(flow.authorizationId);
          updateOAuthServer(server.name, 'authorization_required', [], 'Login OAuth kedaluwarsa.')
            .catch(error => console.error('[copilot] gagal menyimpan status login OAuth', error));
          closeOAuthFlow(flow);
        }, MCP_OAUTH_FLOW_TTL_MS);
        flow.timer.unref();
        oauthFlows.set(login.authorizationId, flow);
        await updateOAuthServer(server.name, 'authorizing', [], '');
        res.json({ authorizationUrl: authorizationUrl.toString() });
        return;
      }

      const tools = await discoverMcpTools(copilot, server);
      await invalidateSessions();
      await updateOAuthServer(server.name, 'connected', tools, '');
      try { await session.disconnect(); }
      catch (disconnectError) { console.error('[copilot] gagal memutus sesi OAuth MCP', disconnectError); }
      try { await copilot.deleteSession(sessionId); }
      catch (deleteError) { console.error('[copilot] gagal menghapus sesi OAuth MCP', deleteError); }
      res.json({ connected: true });
    } catch (error) {
      if (flow) {
        oauthFlows.delete(flow.authorizationId);
        await closeOAuthFlow(flow);
      } else if (session) {
        try { await session.disconnect(); } catch (disconnectError) {
          console.error('[copilot] gagal memutus sesi OAuth MCP', disconnectError);
        }
        try { await copilot.deleteSession(sessionId); } catch (deleteError) {
          console.error('[copilot] gagal menghapus sesi OAuth MCP', deleteError);
        }
      }
      throw new HttpError(502, 'login OAuth MCP gagal: ' + redactMcpOAuthError(error, server.headers));
    } finally {
      oauthStarts.delete(server.name);
    }
  }));

  app.get(MCP_OAUTH_CALLBACK_PATH, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const authorizationId = typeof req.query.state === 'string' ? req.query.state : '';
    const flow = oauthFlows.get(authorizationId);
    if (!flow || flow.processing) {
      res.status(400).type('text').send('Permintaan callback OAuth tidak valid atau sudah digunakan. Kembali ke panel.');
      return;
    }
    const callbackUrl = new URL(req.originalUrl, flow.redirectUri);
    if (callbackUrl.origin !== new URL(flow.redirectUri).origin ||
        callbackUrl.pathname !== MCP_OAUTH_CALLBACK_PATH ||
        callbackUrl.searchParams.get('state') !== flow.authorizationId) {
      res.status(400).type('text').send('Callback OAuth tidak cocok dengan sesi login. Kembali ke panel.');
      return;
    }
    flow.processing = true;
    clearTimeout(flow.timer);
    try {
      await flow.session.rpc.mcp.oauth.complete({
        authorizationId: flow.authorizationId,
        callbackUrl: callbackUrl.toString()
      });
      const server = store.mcpServers.find(item => item.name === flow.serverName);
      if (!server) throw new Error('konektor MCP sudah dihapus');
      const copilot = await requireAuthenticatedClient();
      const tools = await discoverMcpTools(copilot, server);
      const release = beginSessionConfigChange();
      try {
        await invalidateSessions();
        await updateOAuthServer(server.name, 'connected', tools, '');
      } finally {
        release();
      }
      res.type('html').send(
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
        '<title>login selesai</title><p>login OAuth berhasil. tools MCP sudah terhubung; lu bisa balik ke panel.</p>'
      );
    } catch (error) {
      await updateOAuthServer(flow.serverName, 'authorization_required', [],
        redactMcpOAuthError(error, store.mcpServers.find(item => item.name === flow.serverName)?.headers || {}));
      res.status(400).type('text').send('Login OAuth gagal. Kembali ke panel dan coba lagi.');
    } finally {
      oauthFlows.delete(authorizationId);
      await closeOAuthFlow(flow);
    }
  }));

  app.put('/api/copilot/mcp/servers/:name', wrap(async (req, res) => {
    const release = beginSessionConfigChange();
    try {
      const current = store.mcpServers.find(server => server.name === req.params.name);
      if (!current) throw new HttpError(404, 'server MCP tidak ditemukan');
      if (hasOAuthFlow(current.name)) {
        throw new HttpError(409, 'batalkan atau selesaikan login OAuth sebelum mengubah konektor');
      }
      const body = req.body || {};
      const replacements = body.headers === undefined ? {} : body.headers;
      if (!replacements || typeof replacements !== 'object' || Array.isArray(replacements)) {
        throw new HttpError(400, 'header MCP harus berupa object JSON');
      }
      const normalizeHeaderNames = (value, label) => {
        if (value === undefined) return [];
        if (!Array.isArray(value) || value.length > 30 ||
            value.some(name => typeof name !== 'string' || !name || /[\r\n\0]/.test(name))) {
          throw new HttpError(400, label + ' tidak valid');
        }
        return value;
      };
      const removeNames = normalizeHeaderNames(body.removeHeaderNames, 'daftar header yang dihapus');
      const oldNames = new Map(Object.keys(current.headers).map(name => [name.toLowerCase(), name]));
      const remove = new Set(removeNames.map(name => name.toLowerCase()));
      const preserveNames = body.preserveHeaderNames === undefined
        ? Object.keys(current.headers).filter(name => !remove.has(name.toLowerCase()))
        : normalizeHeaderNames(body.preserveHeaderNames, 'daftar header yang dipertahankan');
      const preserve = new Set(preserveNames.map(name => name.toLowerCase()));
      if ([...preserve, ...remove].some(name => !oldNames.has(name)) ||
          [...preserve].some(name => remove.has(name))) {
        throw new HttpError(400, 'header yang dipertahankan atau dihapus tidak dikenal');
      }
      const mergedHeaders = Object.create(null);
      for (const [lower, name] of oldNames) {
        if (preserve.has(lower)) {
          Object.defineProperty(mergedHeaders, name, {
            value: current.headers[name], enumerable: true, configurable: true, writable: true
          });
        }
      }
      for (const [name, value] of Object.entries(replacements)) {
        const oldName = oldNames.get(name.toLowerCase());
        if (oldName) delete mergedHeaders[oldName];
        Object.defineProperty(mergedHeaders, name, {
          value, enumerable: true, configurable: true, writable: true
        });
      }
      const config = validateMcpServer({
        name: current.name,
        url: body.url === undefined ? current.url : body.url,
        headers: mergedHeaders,
        authType: body.authType === undefined ? current.authType : body.authType
      }, HttpError);
      let discoveredTools = [];
      if (config.authType !== 'oauth') {
        const copilot = await requireAuthenticatedClient();
        try {
          discoveredTools = await discoverMcpTools(copilot, config);
        } catch (error) {
          throw new HttpError(502, 'MCP gagal tersambung: ' + redactMcpError(error, config.headers));
        }
      }
      const previous = store.mcpServers;
      const oldPolicies = new Map(current.tools.map(tool => [tool.name, tool.requireApproval]));
      const updated = {
        ...config,
        tools: discoveredTools.map(tool => ({
          ...tool,
          requireApproval: oldPolicies.has(tool.name) ? oldPolicies.get(tool.name) : true
        })),
        status: config.authType === 'oauth' ? 'authorization_required' : 'connected',
        lastError: ''
      };
      await invalidateSessions();
      store.mcpServers = previous.map(server => server === current ? updated : server);
      try { saveStore(); }
      catch (error) {
        store.mcpServers = previous;
        throw error;
      }
      res.json({ server: publicMcpServer(updated) });
    } finally {
      release();
    }
  }));

  app.delete('/api/copilot/mcp/servers/:name', wrap(async (req, res) => {
    const release = beginSessionConfigChange();
    try {
      const previous = store.mcpServers;
      if (hasOAuthFlow(req.params.name)) {
        throw new HttpError(409, 'batalkan atau selesaikan login OAuth sebelum menghapus konektor');
      }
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
      const server = store.mcpServers.find(item => item.name === req.params.name);
      if (!server) throw new HttpError(404, 'server MCP tidak ditemukan');
      const body = req.body || {};
      if (body.allowAllReadOnly === true) {
        await invalidateSessions();
        const previous = server.tools.map(tool => tool.requireApproval);
        const previousMode = store.settings.approvalMode;
        server.tools.forEach(tool => { tool.requireApproval = false; });
        store.settings.approvalMode = 'readOnly';
        try { saveStore(); }
        catch (error) {
          server.tools.forEach((tool, index) => { tool.requireApproval = previous[index]; });
          store.settings.approvalMode = previousMode;
          throw error;
        }
        res.json({ ok: true, updated: server.tools.length, readOnlyOnly: true });
        return;
      }
      const { toolName, requireApproval } = body;
      if (typeof toolName !== 'string' || typeof requireApproval !== 'boolean') {
        throw new HttpError(400, 'nama tool dan kebijakan izin tidak valid');
      }
      const tool = server.tools.find(item => item.name === toolName);
      if (!tool) throw new HttpError(404, 'tool MCP tidak ditemukan; sambungkan ulang server untuk memperbarui daftar tools');
      await invalidateSessions();
      const previous = tool.requireApproval;
      const previousMode = store.settings.approvalMode;
      tool.requireApproval = requireApproval;
      if (!requireApproval) store.settings.approvalMode = 'readOnly';
      try { saveStore(); }
      catch (error) {
        tool.requireApproval = previous;
        store.settings.approvalMode = previousMode;
        throw error;
      }
      res.json({ ok: true, requireApproval });
    } finally {
      release();
    }
  }));
}

module.exports = registerCopilotMcpRoutes;
