'use strict';

const crypto = require('node:crypto');

function registerCopilotAuthRoutes(app, deps) {
  const { wrap, HttpError, scope, getClient, getLoginJob, startLogin, enablePlaintextTokenStorage,
    store, SETTINGS_LANGUAGES, SETTINGS_VERBOSITIES, MAX_CUSTOM_INSTRUCTIONS, DEFAULT_SETTINGS,
    AUTO_COMMAND_PROFILES, sessions, saveStore, refreshClientAfterLogin, beginSessionConfigChange } = deps;
  const previewTickets = new Map();
  const previewCsp = [
    "default-src 'none'",
    "script-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com",
    "style-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://fonts.googleapis.com",
    "font-src https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://fonts.gstatic.com",
    'img-src data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://images.unsplash.com https://images.pexels.com https://placehold.co',
    'media-src data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://images.unsplash.com https://images.pexels.com https://placehold.co',
    "connect-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    'frame-ancestors \'self\'',
    'sandbox allow-scripts'
  ].join('; ');

  app.post('/api/copilot/previews', wrap(async (req, res) => {
    const html = req.body && req.body.html;
    if (typeof html !== 'string' || !html.trim() || html.length > 32000) {
      throw new HttpError(400, 'HTML preview kosong atau terlalu besar');
    }
    const now = Date.now();
    for (const [id, ticket] of previewTickets) {
      if (ticket.expiresAt <= now) previewTickets.delete(id);
    }
    while (previewTickets.size >= 50) previewTickets.delete(previewTickets.keys().next().value);
    const id = crypto.randomBytes(16).toString('hex');
    previewTickets.set(id, { html, expiresAt: now + 60_000 });
    res.json({ url: '/copilot-preview/' + id });
  }));

  app.get('/copilot-preview/:id', (req, res) => {
    const ticket = previewTickets.get(req.params.id);
    previewTickets.delete(req.params.id);
    if (!ticket || ticket.expiresAt <= Date.now()) {
      res.status(404).type('text').send('preview sudah kedaluwarsa');
      return;
    }
    res.removeHeader('X-Frame-Options');
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': previewCsp,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff'
    }).type('html').send(ticket.html);
  });

  app.get('/api/copilot/status', wrap(async (req, res) => {
    const copilot = await getClient();
    const status = await copilot.getAuthStatus();
    res.json({
      ready: true,
      authenticated: !!status.isAuthenticated,
      login: status.login || null,
      authType: status.authType || null,
      loginFlow: getLoginJob() && getLoginJob().running ? { id: getLoginJob().id } : null,
      scope
    });
  }));

  app.get('/api/copilot/settings', wrap(async (req, res) => {
    res.json({ settings: store.settings });
  }));

  app.put('/api/copilot/settings', wrap(async (req, res) => {
    const body = req.body || {};
    const approvalMode = body.approvalMode === undefined ? store.settings.approvalMode : body.approvalMode;
    const timeContext = body.timeContext === undefined
      ? store.settings.timeContext === true
      : body.timeContext;
    const autoCommandProfiles = body.autoCommandProfiles === undefined
      ? (Array.isArray(store.settings.autoCommandProfiles)
          ? store.settings.autoCommandProfiles
          : DEFAULT_SETTINGS.autoCommandProfiles)
      : body.autoCommandProfiles;
    if (!SETTINGS_LANGUAGES.has(body.language) || !SETTINGS_VERBOSITIES.has(body.verbosity) ||
        typeof body.instructions !== 'string' || typeof timeContext !== 'boolean' ||
        !['manual', 'readOnly', 'allowAll'].includes(approvalMode) ||
        !Array.isArray(autoCommandProfiles) ||
        autoCommandProfiles.length > AUTO_COMMAND_PROFILES.size ||
        new Set(autoCommandProfiles).size !== autoCommandProfiles.length ||
        autoCommandProfiles.some(profile => !AUTO_COMMAND_PROFILES.has(profile))) {
      throw new HttpError(400, 'pengaturan bahasa, detail jawaban, instruksi, privasi, atau mode persetujuan tidak valid');
    }
    if (body.instructions.length > MAX_CUSTOM_INSTRUCTIONS) {
      throw new HttpError(413, 'instruksi tambahan terlalu panjang (maks 12000 karakter)');
    }
    const next = {
      language: body.language,
      verbosity: body.verbosity,
      instructions: body.instructions.trim(),
      approvalMode,
      timeContext,
      autoCommandProfiles: [...autoCommandProfiles]
    };
    const unchanged = Object.keys(DEFAULT_SETTINGS).every(key => {
      if (Array.isArray(next[key])) {
        return Array.isArray(store.settings[key]) &&
          store.settings[key].length === next[key].length &&
          next[key].every((value, index) => value === store.settings[key][index]);
      }
      return store.settings[key] === next[key];
    });
    if (unchanged) {
      res.json({ settings: store.settings, applied: true });
      return;
    }
    const release = beginSessionConfigChange();
    try {
      for (const [chatId, session] of [...sessions.entries()]) {
        await session.disconnect();
        sessions.delete(chatId);
      }
      const previous = store.settings;
      store.settings = next;
      try { saveStore(); }
      catch (error) {
        store.settings = previous;
        throw error;
      }
      res.json({ settings: store.settings, applied: true });
    } finally {
      release();
    }
  }));

  app.post('/api/copilot/login', wrap(async (req, res) => {
    const copilot = await getClient();
    const status = await copilot.getAuthStatus();
    if (status.isAuthenticated) return res.json({ authenticated: true });
    if (!req.body || req.body.allowPlaintext !== true) {
      throw new HttpError(400, 'persetujuan penyimpanan token plaintext diperlukan');
    }
    enablePlaintextTokenStorage();
    const job = startLogin();
    res.status(202).json({ id: job.id, running: job.running });
  }));

  app.get('/api/copilot/login/:id', wrap(async (req, res) => {
    const job = getLoginJob();
    if (!job || job.id !== req.params.id) throw new HttpError(404, 'proses login tidak ditemukan atau sudah diganti');
    const after = Math.max(0, Number.parseInt(req.query.after, 10) || 0);
    let copilot = await getClient();
    let status = await copilot.getAuthStatus();
    if (job.done && !status.isAuthenticated) {
      copilot = await refreshClientAfterLogin(job);
      status = await copilot.getAuthStatus();
    }
    res.json({
      output: job.output.slice(after),
      next: job.output.length,
      running: job.running,
      done: job.done,
      authenticated: !!status.isAuthenticated,
      error: job.error
    });
  }));
}

module.exports = registerCopilotAuthRoutes;
