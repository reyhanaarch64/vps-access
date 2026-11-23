'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const registerCopilotAuthRoutes = require('./auth');

function createRouteHarness() {
  const routes = new Map();
  const defaultSettings = {
    language: 'auto',
    verbosity: 'balanced',
    instructions: '',
    approvalMode: 'manual',
    timeContext: false,
    autoCommandProfiles: ['inspection', 'checks']
  };
  const app = {
    get: (route, handler) => routes.set('GET ' + route, handler),
    post: (route, handler) => routes.set('POST ' + route, handler),
    put: (route, handler) => routes.set('PUT ' + route, handler)
  };
  registerCopilotAuthRoutes(app, {
    wrap: handler => handler,
    HttpError: class HttpError extends Error {
      constructor(status, message) { super(message); this.status = status; }
    },
    scope: '/',
    getClient: async () => ({}),
    getLoginJob: () => null,
    startLogin() {},
    enablePlaintextTokenStorage() {},
    store: { settings: { ...defaultSettings, autoCommandProfiles: [...defaultSettings.autoCommandProfiles] } },
    SETTINGS_LANGUAGES: new Set(['auto', 'id', 'en']),
    SETTINGS_VERBOSITIES: new Set(['concise', 'balanced', 'detailed']),
    MAX_CUSTOM_INSTRUCTIONS: 12000,
    DEFAULT_SETTINGS: defaultSettings,
    AUTO_COMMAND_PROFILES: new Set(['inspection', 'checks']),
    sessions: new Map(),
    saveStore() {},
    refreshClientAfterLogin: async () => ({}),
    beginSessionConfigChange() { return () => {}; }
  });
  return routes;
}

function responseHarness() {
  const response = { statusCode: 200, headers: {} };
  return {
    response,
    status(code) { response.statusCode = code; return this; },
    json(value) { response.body = value; },
    type(value) { response.contentType = value; return this; },
    set(headers) { Object.assign(response.headers, headers); return this; },
    removeHeader(name) { response.removedHeader = name; },
    send(value) { response.body = value; }
  };
}

test('serves HTML previews with a single-use sandboxed CSP ticket', async () => {
  const routes = createRouteHarness();
  const createRes = responseHarness();
  await routes.get('POST /api/copilot/previews')({
    body: { html: '<!doctype html><p>isolated</p>' }
  }, createRes, error => { throw error; });
  assert.match(createRes.response.body.url, /^\/copilot-preview\/[a-f0-9]{32}$/);

  const id = createRes.response.body.url.split('/').pop();
  const frameRes = responseHarness();
  await routes.get('GET /copilot-preview/:id')({ params: { id } }, frameRes, error => { throw error; });
  assert.equal(frameRes.response.body, '<!doctype html><p>isolated</p>');
  assert.equal(frameRes.response.removedHeader, 'X-Frame-Options');
  assert.equal(frameRes.response.headers['Cache-Control'], 'no-store');
  assert.match(frameRes.response.headers['Content-Security-Policy'], /connect-src 'none'/);
  assert.match(frameRes.response.headers['Content-Security-Policy'], /sandbox allow-scripts/);
  assert.match(frameRes.response.headers['Content-Security-Policy'], /frame-ancestors 'self'/);

  const replayRes = responseHarness();
  await routes.get('GET /copilot-preview/:id')({ params: { id } }, replayRes, error => { throw error; });
  assert.equal(replayRes.response.statusCode, 404);
});

test('settings accept only unique supported auto command profiles', async () => {
  const invalidRoutes = createRouteHarness();
  const invalid = invalidRoutes.get('PUT /api/copilot/settings');
  await assert.rejects(invalid({
    body: {
      language: 'auto',
      verbosity: 'balanced',
      instructions: '',
      approvalMode: 'manual',
      timeContext: false,
      autoCommandProfiles: ['shell']
    }
  }, responseHarness()), error => error.status === 400);
  await assert.rejects(invalid({
    body: {
      language: 'auto',
      verbosity: 'balanced',
      instructions: '',
      approvalMode: 'manual',
      timeContext: false,
      autoCommandProfiles: ['inspection', 'inspection']
    }
  }, responseHarness()), error => error.status === 400);

  const routes = createRouteHarness();
  const res = responseHarness();
  await routes.get('PUT /api/copilot/settings')({
    body: {
      language: 'auto',
      verbosity: 'balanced',
      instructions: '',
      approvalMode: 'manual',
      timeContext: false,
      autoCommandProfiles: ['inspection']
    }
  }, res);
  assert.deepEqual(res.response.body.settings.autoCommandProfiles, ['inspection']);
});
