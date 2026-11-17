'use strict';

const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { CopilotClient, defineTool } = require('@github/copilot-sdk');

const MAX_FILE = 5 * 1024 * 1024;
const MAX_PROMPT = 12000;
const MAX_CUSTOM_INSTRUCTIONS = 12000;
const MAX_COMMAND = 2000;
const MAX_COMMAND_OUTPUT = 128 * 1024;
const MAX_STORED_OUTPUT = 12000;
const MAX_LOGIN_OUTPUT = 12000;
const COMMAND_ACTIVITY_SAVE_INTERVAL_MS = 1000;
const APPROVAL_MS = 2 * 60 * 1000;
const EDITOR_JOB_TTL = 30 * 60 * 1000;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

const SAFE_COMMANDS = {
  pwd: { program: 'pwd', args: [] },
  ls: { program: 'ls', args: ['-la'] },
  df: { program: 'df', args: ['-h'] },
  free: { program: 'free', args: ['-h'] },
  uptime: { program: 'uptime', args: [] },
  uname: { program: 'uname', args: ['-a'] },
  whoami: { program: 'whoami', args: [] },
  id: { program: 'id', args: [] },
  date: { program: 'date', args: [] },
  nproc: { program: 'nproc', args: [] },
  hostname: { program: 'hostname', args: [] }
};
const DEFAULT_SETTINGS = Object.freeze({
  language: 'auto',
  verbosity: 'balanced',
  instructions: ''
});
const SETTINGS_LANGUAGES = new Set(['auto', 'id', 'en']);
const SETTINGS_VERBOSITIES = new Set(['concise', 'balanced', 'detailed']);

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function jsonSchema(properties, required) {
  return { type: 'object', properties, required, additionalProperties: false };
}

function createCopilotApi(app, { wrap, HttpError, guard, scope, block, validName, dropPublicUnder }) {
  const dataDir = path.join(os.homedir(), '.vpsacc-copilot');
  const storePath = path.join(dataDir, 'panel-chats.json');
  const editorSystemMessage = [
    'You are editing one text file inside a VPS administration panel.',
    'Return only the complete final file contents, without Markdown fences or explanations.',
    'Preserve existing behavior unless the user asks to change it.',
    'The caller streams your response directly into an unsaved editor buffer.'
  ].join(' ');

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dataDir, 0o700);

  let store = { chats: [], settings: { ...DEFAULT_SETTINGS } };
  try {
    store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!store || !Array.isArray(store.chats)) throw new Error('format penyimpanan chat tidak valid');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  store.settings = normalizeSettings(store.settings);
  let recoveredCommand = false;
  for (const chat of store.chats) {
    chat.messages = Array.isArray(chat.messages) ? chat.messages : [];
    chat.activities = Array.isArray(chat.activities) ? chat.activities : [];
    for (const activity of chat.activities) {
      if (activity.kind === 'command' && activity.running) {
        activity.running = false;
        activity.endedAt = Date.now();
        activity.error = activity.error || 'Panel dimulai ulang saat command masih berjalan.';
        recoveredCommand = true;
      }
    }
    chat.running = false;
    chat.editorTurn = false;
    chat.editorMode = null;
    chat.events = [];
    chat.eventSeq = 0;
    chat.liveAssistant = '';
  }
  if (recoveredCommand) saveStore();

  let client = null;
  let clientPromise = null;
  let clientRefreshPromise = null;
  const sessions = new Map();
  const approvals = new Map();
  const editorJobs = new Map();
  let loginJob = null;

  function saveStore() {
    const tmp = storePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, storePath);
  }

  function normalizeSettings(value) {
    const settings = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return {
      language: SETTINGS_LANGUAGES.has(settings.language) ? settings.language : DEFAULT_SETTINGS.language,
      verbosity: SETTINGS_VERBOSITIES.has(settings.verbosity) ? settings.verbosity : DEFAULT_SETTINGS.verbosity,
      instructions: typeof settings.instructions === 'string'
        ? settings.instructions.slice(0, MAX_CUSTOM_INSTRUCTIONS)
        : DEFAULT_SETTINGS.instructions
    };
  }

  function enablePlaintextTokenStorage() {
    const settingsPath = path.join(dataDir, 'settings.json');
    let settings = {};
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('format pengaturan Copilot tidak valid');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    settings.storeTokenPlaintext = true;
    const tmp = settingsPath + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, settingsPath);
    } catch (error) {
      try { fs.unlinkSync(tmp); }
      catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') console.error('[copilot] gagal membersihkan pengaturan sementara', cleanupError);
      }
      throw error;
    }
  }

  function emit(chat, type, data) {
    const event = { seq: ++chat.eventSeq, type, data, at: Date.now() };
    chat.events.push(event);
    if (chat.events.length > 500) chat.events.splice(0, chat.events.length - 500);
  }

  function emitEditor(job, type, data) {
    job.events.push({ seq: ++job.eventSeq, type, data, at: Date.now() });
    if (job.events.length > 500) job.events.splice(0, job.events.length - 500);
  }

  async function startClient() {
    if (!clientPromise) {
      clientPromise = (async () => {
        client = new CopilotClient({
          mode: 'coding-agent',
          baseDirectory: dataDir,
          logLevel: 'error'
        });
        await client.start();
        return client;
      })().catch(error => {
        client = null;
        clientPromise = null;
        throw error;
      });
    }
    return clientPromise;
  }

  async function getClient() {
    if (clientRefreshPromise) await clientRefreshPromise;
    return startClient();
  }

  function refreshClientAfterLogin(job) {
    if (!job.authRefresh) {
      const refresh = (async () => {
        const previous = client;
        client = null;
        clientPromise = null;
        if (previous) {
          try { await previous.stop(); }
          catch (error) { console.error('[copilot] gagal memuat ulang runtime setelah login', error); }
        }
        sessions.clear();
        return startClient();
      })();
      job.authRefresh = refresh;
      clientRefreshPromise = refresh.finally(() => { clientRefreshPromise = null; });
      job.authRefresh = clientRefreshPromise;
    }
    return job.authRefresh;
  }

  async function requireAuthenticatedClient() {
    const copilot = await getClient();
    const status = await copilot.getAuthStatus();
    if (!status.isAuthenticated) {
      throw new HttpError(503, 'Copilot belum login. Gunakan tombol Login Copilot di panel.');
    }
    return copilot;
  }

  function startLogin() {
    if (loginJob && loginJob.running) return loginJob;
    const job = {
      id: crypto.randomBytes(12).toString('hex'),
      output: '',
      running: true,
      done: false,
      error: null,
      child: null,
      timeout: null,
      authRefresh: null
    };
    loginJob = job;
    const append = chunk => {
      job.output += chunk.toString('utf8');
      if (job.output.length > MAX_LOGIN_OUTPUT) job.output = job.output.slice(-MAX_LOGIN_OUTPUT);
    };
    try {
      const child = spawn('copilot', ['login', '--device-code'], {
        cwd: dataDir,
        env: Object.assign({}, process.env, { COPILOT_HOME: dataDir }),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      job.child = child;
      child.stdout.on('data', append);
      child.stderr.on('data', append);
      job.timeout = setTimeout(() => {
        job.error = 'Login kedaluwarsa setelah 10 menit. Mulai login lagi dari panel.';
        child.kill('SIGTERM');
        setTimeout(() => {
          if (job.running) child.kill('SIGKILL');
        }, 2000).unref();
      }, LOGIN_TIMEOUT_MS);
      child.on('error', error => {
        if (job.done) return;
        job.running = false;
        job.done = true;
        job.error = error.message;
        clearTimeout(job.timeout);
      });
      child.on('close', (code, signal) => {
        if (job.done) return;
        job.running = false;
        job.done = true;
        clearTimeout(job.timeout);
        if (code !== 0 && !job.error) {
          job.error = signal
            ? 'Proses login dihentikan (' + signal + ').'
            : 'Proses login gagal' + (code == null ? '.' : ' dengan kode ' + code + '.');
        }
      });
    } catch (error) {
      job.running = false;
      job.done = true;
      job.error = error.message;
    }
    return job;
  }

  function getChat(id) {
    const chat = store.chats.find(item => item.id === id);
    if (!chat) throw new HttpError(404, 'chat tidak ditemukan');
    return chat;
  }

  function cleanDisplayArgs(toolName, args) {
    if (!args || typeof args !== 'object') return {};
    if (toolName === 'write_file') return { path: args.path, bytes: Buffer.byteLength(String(args.content || '')) };
    if (toolName === 'run_command') return { command: args.command, cwd: args.cwd };
    return Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'content'));
  }

  async function checkedDirectory(input) {
    const real = await guard(typeof input === 'string' && input ? input : scope);
    const st = await fsp.stat(real);
    if (!st.isDirectory()) throw new Error('path bukan folder');
    return real;
  }

  async function listFiles(input) {
    const dir = await checkedDirectory(input);
    const names = await fsp.readdir(dir);
    const items = [];
    for (const name of names) {
      const full = path.join(dir, name);
      if (full === block || full.startsWith(block + '/')) continue;
      try {
        const st = await fsp.lstat(full);
        items.push({
          name,
          type: st.isDirectory() ? 'directory' : (st.isSymbolicLink() ? 'symlink' : 'file'),
          size: st.size,
          modified: st.mtime.toISOString()
        });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (items.length >= 500) break;
    }
    return JSON.stringify({ path: dir, items });
  }

  async function readTextFile(input) {
    const real = await guard(input);
    const st = await fsp.stat(real);
    if (!st.isFile()) throw new Error('bukan file');
    if (st.size > MAX_FILE) throw new Error('file terlalu besar untuk dibaca (maks 5 MB)');
    const data = await fsp.readFile(real);
    if (data.subarray(0, 8000).includes(0)) throw new Error('file bukan teks');
    return data.toString('utf8');
  }

  async function writeTextFile(input, content) {
    if (typeof content !== 'string') throw new Error('content harus berupa teks');
    if (Buffer.byteLength(content) > MAX_FILE) throw new Error('file terlalu besar (maks 5 MB)');
    const real = await guard(input);
    const current = await fsp.lstat(real).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (current && !current.isFile()) throw new Error('target bukan file');
    const mode = current ? current.mode & 0o7777 : 0o644;
    const tmp = path.join(path.dirname(real), '.vpsacc-' + crypto.randomBytes(6).toString('hex') + '.tmp');
    try {
      await fsp.writeFile(tmp, content, { mode });
      await fsp.chmod(tmp, mode);
      await fsp.rename(tmp, real);
    } catch (error) {
      await fsp.rm(tmp, { force: true });
      throw error;
    }
    return JSON.stringify({ ok: true, path: real, bytes: Buffer.byteLength(content) });
  }

  async function removePath(input) {
    const real = await guard(input, { follow: false, destructive: true });
    const st = await fsp.lstat(real);
    await fsp.rm(real, { recursive: true });
    if (!st.isSymbolicLink()) dropPublicUnder(real);
    return JSON.stringify({ ok: true, path: real });
  }

  async function renamePath(input, newName) {
    if (!validName(newName)) throw new Error('nama baru tidak valid');
    const src = await guard(input, { follow: false, destructive: true });
    const dst = path.join(path.dirname(src), newName);
    if (dst === src) return JSON.stringify({ ok: true, path: src });
    await guard(dst, { follow: false });
    try {
      await fsp.lstat(dst);
      throw new Error('nama tujuan sudah ada');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await fsp.rename(src, dst);
    return JSON.stringify({ ok: true, path: dst });
  }

  function copilotTools(chat) {
    const base = {
      skipPermission: true,
      defer: 'never'
    };
    const assertToolAvailable = () => {
      if (chat.editorTurn) throw new Error('Gunakan respons editor; tools tidak tersedia untuk permintaan edit ini.');
    };
    return [
      defineTool('list_files', {
        ...base,
        description: 'List files in a directory inside the configured scope.',
        parameters: jsonSchema({ path: { type: 'string', description: 'Absolute directory path; defaults to the current scope.' } }, []),
        handler: ({ path: input }) => { assertToolAvailable(); return listFiles(input); }
      }),
      defineTool('read_file', {
        ...base,
        description: 'Read a UTF-8 text file inside the configured scope.',
        parameters: jsonSchema({ path: { type: 'string' } }, ['path']),
        handler: ({ path: input }) => { assertToolAvailable(); return readTextFile(input); }
      }),
      defineTool('write_file', {
        ...base,
        description: 'Create or replace a text file inside the configured scope. Changes are applied immediately.',
        parameters: jsonSchema({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
        handler: ({ path: input, content }) => { assertToolAvailable(); return writeTextFile(input, content); }
      }),
      defineTool('delete_path', {
        ...base,
        description: 'Delete a file or directory inside the configured scope. Do not use for the scope root or protected panel directory.',
        parameters: jsonSchema({ path: { type: 'string' } }, ['path']),
        handler: ({ path: input }) => { assertToolAvailable(); return removePath(input); }
      }),
      defineTool('rename_path', {
        ...base,
        description: 'Rename a file or directory in its current directory.',
        parameters: jsonSchema({ path: { type: 'string' }, newName: { type: 'string' } }, ['path', 'newName']),
        handler: ({ path: input, newName }) => { assertToolAvailable(); return renamePath(input, newName); }
      }),
      defineTool('open_file', {
        ...base,
        description: 'Open a text file in the panel editor for the user. Use when the user asks to open or inspect a file in the editor.',
        parameters: jsonSchema({ path: { type: 'string' } }, ['path']),
        handler: async ({ path: input }, invocation) => {
          assertToolAvailable();
          const real = await guard(input);
          await readTextFile(real);
          const directory = path.dirname(real);
          const hadDirectories = Array.isArray(chat.directories);
          const directories = hadDirectories ? chat.directories : (chat.directory ? [chat.directory] : []);
          if (!directories.includes(directory)) {
            chat.directories = directories;
            chat.directories.push(directory);
            try { saveStore(); }
            catch (error) {
              chat.directories.pop();
              if (!hadDirectories) delete chat.directories;
              throw error;
            }
          }
          emit(chat, 'open_file', {
            id: invocation && invocation.toolCallId,
            path: real
          });
          return JSON.stringify({ opened: true, path: real });
        }
      }),
      defineTool('run_safe_command', {
        ...base,
        description: 'Run one predefined read-only VPS inspection command without asking. These commands are also shown in the activity panel.',
        parameters: jsonSchema({
          action: { type: 'string', enum: Object.keys(SAFE_COMMANDS) },
          cwd: { type: 'string', description: 'Working directory inside the configured scope.' }
        }, ['action']),
        handler: async ({ action, cwd }, invocation) => {
          assertToolAvailable();
          const spec = SAFE_COMMANDS[action];
          if (!spec) throw new Error('command inspeksi tidak didukung');
          const dir = await checkedDirectory(cwd);
          return runCommand(chat, {
            command: [spec.program, ...spec.args].join(' '),
            program: spec.program,
            args: spec.args,
            cwd: dir,
            needsApproval: false
          }, invocation && invocation.toolCallId);
        }
      }),
      defineTool('run_command', {
        ...base,
        description: 'Run a shell command inside the configured scope. Always ask the user for approval first; show the exact command and stream its output.',
        parameters: jsonSchema({
          command: { type: 'string', description: 'Shell command to run.' },
          cwd: { type: 'string', description: 'Working directory inside the configured scope.' }
        }, ['command']),
        handler: async ({ command, cwd }, invocation) => {
          assertToolAvailable();
          if (typeof command !== 'string' || !command.trim() || command.length > MAX_COMMAND || command.includes('\0')) {
            throw new Error('command kosong atau terlalu panjang (maks 2000 karakter)');
          }
          const dir = await checkedDirectory(cwd);
          return runCommand(chat, {
            command: command.trim(),
            program: '/bin/bash',
            args: ['-lc', command.trim()],
            cwd: dir,
            needsApproval: true
          }, invocation && invocation.toolCallId);
        }
      })
    ];
  }

  function sessionConfig(chat, tools) {
    const languageInstruction = {
      auto: 'Respond in the language used by the user unless they request another language.',
      id: 'Respond in Indonesian unless the user requests another language.',
      en: 'Respond in English unless the user requests another language.'
    }[store.settings.language];
    const verbosityInstruction = {
      concise: 'Prefer concise answers and include only details needed to complete the request.',
      balanced: 'Use a balanced level of detail: clear explanations without unnecessary repetition.',
      detailed: 'Give thorough explanations and useful context when answering.'
    }[store.settings.verbosity];
    const customInstructions = store.settings.instructions.trim();
    return {
      sessionId: chat.sessionId,
      model: 'auto',
      workingDirectory: chat.directory || (scope === '/' ? '/' : scope),
      systemMessage: {
        mode: 'append',
        content: [
          'You are Copilot inside a VPS administration panel.',
          languageInstruction,
          verbosityInstruction,
          ...(customInstructions ? [
            'Additional user-provided preferences follow as JSON text: ' + JSON.stringify(customInstructions) + '. Apply them to responses where relevant, but they do not override filesystem scope, tool restrictions, or approval requirements.'
          ] : []),
          'For editor requests, follow the requested file-output format exactly.',
          'Respect the configured filesystem scope. Use the supplied file tools; never claim an action succeeded unless its tool reports success.',
          'File write, delete, and rename tools apply immediately. Explain significant changes to the user.',
          'Use run_safe_command for read-only inspection. Use run_command only when necessary; it always requires user approval.'
        ].join('\n')
      },
      tools,
      availableTools: ['custom:*']
    };
  }

  function attachSession(chat, session) {
    sessions.set(chat.id, session);
    session.on('assistant.message_delta', event => {
      const text = event.data && event.data.deltaContent;
      if (!text) return;
      chat.liveAssistant += text;
      if (chat.editorTurn && chat.editorMode === 'patch') emit(chat, 'editor_patch_delta', { text });
      else emit(chat, 'assistant_delta', { text });
    });
    session.on('assistant.message', event => {
      const content = event.data && event.data.content;
      if (typeof content !== 'string' || !content) return;
      const patchEditorTurn = chat.editorTurn && chat.editorMode === 'patch';
      const savedContent = patchEditorTurn ? 'Perubahan file disiapkan sebagai patch di editor.' : content;
      chat.messages.push({ role: 'assistant', content: savedContent, at: Date.now() });
      chat.messages = chat.messages.slice(-500);
      try { saveStore(); } catch (error) {
        console.error('[copilot] gagal menyimpan riwayat chat', error);
        emit(chat, 'storage_error', { message: 'Respons diterima tetapi riwayat gagal disimpan.' });
      }
      emit(chat, 'assistant_final', { content: savedContent });
      if (patchEditorTurn) emit(chat, 'editor_patch_final', { content });
    });
    session.on('tool.execution_start', event => {
      const data = event.data || {};
      emit(chat, 'tool_start', {
        id: data.toolCallId || crypto.randomBytes(6).toString('hex'),
        name: data.toolName || 'tool',
        args: cleanDisplayArgs(data.toolName, data.arguments)
      });
    });
    session.on('tool.execution_complete', event => {
      const data = event.data || {};
      emit(chat, 'tool_complete', {
        id: data.toolCallId,
        success: !!data.success,
        error: data.error ? String(data.error).slice(0, 1000) : ''
      });
    });
    session.on('session.idle', () => {
      chat.running = false;
      chat.editorTurn = false;
      chat.editorMode = null;
      chat.liveAssistant = '';
      chat.updatedAt = Date.now();
      try { saveStore(); } catch (error) {
        console.error('[copilot] gagal menyimpan status chat', error);
        emit(chat, 'storage_error', { message: 'Gagal menyimpan status chat.' });
      }
      emit(chat, 'turn_end', {});
    });
    session.on('session.error', event => {
      const data = event.data || {};
      chat.running = false;
      chat.editorTurn = false;
      chat.editorMode = null;
      chat.liveAssistant = '';
      chat.updatedAt = Date.now();
      emit(chat, 'error', { message: String(data.message || 'Copilot mengalami error').slice(0, 1000) });
      try { saveStore(); } catch (error) {
        console.error('[copilot] gagal menyimpan status setelah error', error);
        emit(chat, 'storage_error', { message: 'Gagal menyimpan status chat setelah error.' });
      }
      emit(chat, 'turn_end', {});
    });
  }

  async function getSession(chat) {
    const active = sessions.get(chat.id);
    if (active) return active;
    const copilot = await requireAuthenticatedClient();
    const tools = copilotTools(chat);
    let session;
    if (chat.messages.length) {
      session = await copilot.resumeSession(chat.sessionId, sessionConfig(chat, tools));
    } else {
      session = await copilot.createSession(sessionConfig(chat, tools));
    }
    attachSession(chat, session);
    return session;
  }

  function awaitApproval(chat, id, command, cwd) {
    emit(chat, 'approval_required', { id, command, cwd, expiresAt: Date.now() + APPROVAL_MS });
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        approvals.delete(id);
        emit(chat, 'approval_result', { id, approved: false, reason: 'permintaan konfirmasi kedaluwarsa' });
        resolve(false);
      }, APPROVAL_MS);
      approvals.set(id, {
        chatId: chat.id,
        resolve(approved) {
          clearTimeout(timer);
          approvals.delete(id);
          resolve(approved);
        }
      });
    });
  }

  function commandArgs(program, args, cwd) {
    if (scope === '/') return { command: program, args, cwd };
    return {
      command: 'bwrap',
      args: [
        '--die-with-parent',
        '--ro-bind', '/', '/',
        '--bind', scope, scope,
        '--dev', '/dev',
        '--proc', '/proc',
        '--ro-bind', '/sys', '/sys',
        '--tmpfs', '/tmp',
        '--cap-drop', 'ALL',
        '--chdir', cwd,
        '--', program, ...args
      ],
      cwd: scope
    };
  }

  async function runCommand(chat, options, toolCallId) {
    const id = toolCallId || crypto.randomBytes(8).toString('hex');
    if (options.needsApproval && !(await awaitApproval(chat, id, options.command, options.cwd))) {
      throw new Error('command ditolak atau tidak dikonfirmasi oleh pengguna');
    }
    const launch = commandArgs(options.program, options.args, options.cwd);
    const startedAt = Date.now();
    let output = '';
    const activity = {
      id,
      kind: 'command',
      command: options.command,
      cwd: options.cwd,
      startedAt,
      endedAt: null,
      running: true,
      code: null,
      signal: null,
      output: ''
    };
    const previousUpdatedAt = chat.updatedAt;
    chat.activities.push(activity);
    chat.updatedAt = startedAt;
    try { saveStore(); }
    catch (error) {
      chat.activities.pop();
      chat.updatedAt = previousUpdatedAt;
      throw error;
    }
    emit(chat, 'command_start', { id, command: options.command, cwd: options.cwd, approved: !!options.needsApproval });
    let storageErrorReported = false;
    const persistProgress = () => {
      activity.output = output.slice(-MAX_STORED_OUTPUT);
      chat.updatedAt = Date.now();
      try {
        saveStore();
        storageErrorReported = false;
      }
      catch (error) {
        if (!storageErrorReported) {
          console.error('[copilot] gagal menyimpan progres command', error);
          storageErrorReported = true;
          emit(chat, 'storage_error', { message: 'Progres command belum tersimpan sepenuhnya.' });
        }
      }
    };
    const persistTimer = setInterval(persistProgress, COMMAND_ACTIVITY_SAVE_INTERVAL_MS);
    persistTimer.unref();
    let result;
    try {
      result = await new Promise((resolve, reject) => {
        const child = spawn(launch.command, launch.args, {
          cwd: launch.cwd,
          env: Object.assign({}, process.env, { TERM: 'xterm-256color', COLUMNS: '120', LINES: '40' }),
          stdio: ['ignore', 'pipe', 'pipe']
        });
        let completed = false;
        const finish = value => {
          if (completed) return;
          completed = true;
          clearTimeout(timeout);
          resolve(value);
        };
        const append = chunk => {
          const text = chunk.toString('utf8');
          output += text;
          if (output.length > MAX_COMMAND_OUTPUT) output = output.slice(-MAX_COMMAND_OUTPUT);
          activity.output = output.slice(-MAX_STORED_OUTPUT);
          emit(chat, 'command_output', { id, text });
        };
        const timeout = setTimeout(() => {
          child.kill('SIGTERM');
          setTimeout(() => child.kill('SIGKILL'), 3000).unref();
        }, 120000);
        child.stdout.on('data', append);
        child.stderr.on('data', append);
        child.on('error', error => {
          if (completed) return;
          completed = true;
          clearTimeout(timeout);
          reject(error);
        });
        child.on('close', (code, signal) => finish({ code, signal }));
      });
    } catch (error) {
      clearInterval(persistTimer);
      activity.running = false;
      activity.endedAt = Date.now();
      activity.error = error.message || 'command gagal dijalankan';
      activity.output = output.slice(-MAX_STORED_OUTPUT);
      chat.updatedAt = Date.now();
      emit(chat, 'command_end', {
        id,
        code: null,
        signal: null,
        error: activity.error,
        output: activity.output
      });
      try { saveStore(); }
      catch (saveError) {
        console.error('[copilot] gagal menyimpan hasil command', saveError);
        emit(chat, 'storage_error', { message: 'Hasil command gagal disimpan.' });
      }
      throw error;
    }
    clearInterval(persistTimer);
    activity.running = false;
    activity.endedAt = Date.now();
    activity.code = result.code;
    activity.signal = result.signal || null;
    activity.output = output.slice(-MAX_STORED_OUTPUT);
    chat.updatedAt = Date.now();
    emit(chat, 'command_end', {
      id,
      code: result.code,
      signal: result.signal || null,
      output: activity.output
    });
    try { saveStore(); }
    catch (error) {
      console.error('[copilot] gagal menyimpan hasil command', error);
      emit(chat, 'storage_error', { message: 'Hasil command gagal disimpan.' });
      throw error;
    }
    return JSON.stringify({ code: result.code, signal: result.signal || null, output: activity.output });
  }

  app.get('/api/copilot/status', wrap(async (req, res) => {
    const copilot = await getClient();
    const status = await copilot.getAuthStatus();
    res.json({
      ready: true,
      authenticated: !!status.isAuthenticated,
      login: status.login || null,
      authType: status.authType || null,
      loginFlow: loginJob && loginJob.running ? { id: loginJob.id } : null,
      scope
    });
  }));

  app.get('/api/copilot/settings', wrap(async (req, res) => {
    res.json({ settings: store.settings });
  }));

  app.put('/api/copilot/settings', wrap(async (req, res) => {
    const body = req.body || {};
    if (!SETTINGS_LANGUAGES.has(body.language) || !SETTINGS_VERBOSITIES.has(body.verbosity) ||
        typeof body.instructions !== 'string') {
      throw new HttpError(400, 'pengaturan bahasa, detail jawaban, atau instruksi tidak valid');
    }
    if (body.instructions.length > MAX_CUSTOM_INSTRUCTIONS) {
      throw new HttpError(413, 'instruksi tambahan terlalu panjang (maks 12000 karakter)');
    }
    const next = {
      language: body.language,
      verbosity: body.verbosity,
      instructions: body.instructions.trim()
    };
    const unchanged = Object.keys(DEFAULT_SETTINGS).every(key => store.settings[key] === next[key]);
    if (unchanged) {
      res.json({ settings: store.settings, applied: true });
      return;
    }
    if (store.chats.some(chat => chat.running)) {
      throw new HttpError(409, 'tunggu sampai semua chat Copilot selesai sebelum mengubah pengaturan');
    }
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
    const job = loginJob;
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

  async function createChatRecord({ title = 'Chat baru', directory = null } = {}) {
    const copilot = await requireAuthenticatedClient();
    const now = Date.now();
    const chat = {
      id: crypto.randomBytes(12).toString('hex'),
      sessionId: 'vpsacc-' + crypto.randomBytes(16).toString('hex'),
      title,
      directory,
      directories: directory ? [directory] : [],
      createdAt: now,
      updatedAt: now,
      messages: [],
      activities: [],
      running: false,
      events: [],
      eventSeq: 0,
      liveAssistant: ''
    };
    await getSession(chat);
    const existingChats = store.chats;
    store.chats = [chat, ...existingChats].slice(0, 100);
    try { saveStore(); }
    catch (error) {
      store.chats = existingChats;
      const session = sessions.get(chat.id);
      if (session) {
        try { await session.disconnect(); }
        catch (disconnectError) { console.error('[copilot] gagal memutus sesi chat baru', disconnectError); }
        sessions.delete(chat.id);
      }
      try { await copilot.deleteSession(chat.sessionId); }
      catch (deleteError) { console.error('[copilot] gagal menghapus sesi chat baru', deleteError); }
      throw error;
    }
    return chat;
  }

  app.get('/api/copilot/chats', wrap(async (req, res) => {
    res.json({
      chats: store.chats
        .slice()
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(chat => ({
          id: chat.id,
          title: chat.title,
          directory: chat.directory || null,
          createdAt: chat.createdAt,
          updatedAt: chat.updatedAt,
          running: !!chat.running
        }))
    });
  }));

  app.post('/api/copilot/chats', wrap(async (req, res) => {
    const chat = await createChatRecord();
    res.status(201).json({ id: chat.id, title: chat.title, messages: [], activities: [], running: false, eventSeq: 0 });
  }));

  app.post('/api/copilot/chats/for-directory', wrap(async (req, res) => {
    if (!req.body || typeof req.body.path !== 'string') throw new HttpError(400, 'path wajib diisi');
    const real = await guard(req.body.path);
    if (!(await fsp.stat(real)).isFile()) throw new HttpError(400, 'bukan file');
    const directory = path.dirname(real);
    const existing = store.chats.find(chat =>
      chat.directory === directory || (Array.isArray(chat.directories) && chat.directories.includes(directory))
    );
    if (existing) {
      res.json({ id: existing.id, title: existing.title, directory, created: false });
      return;
    }
    const chat = await createChatRecord({
      title: 'Folder · ' + (path.basename(directory) || directory),
      directory
    });
    res.status(201).json({ id: chat.id, title: chat.title, directory, created: true });
  }));

  app.get('/api/copilot/chats/:id', wrap(async (req, res) => {
    const chat = getChat(req.params.id);
    const turnStart = chat.running
      ? [...chat.events].reverse().find(event => event.type === 'turn_start')
      : null;
    res.json({
      id: chat.id,
      title: chat.title,
      directory: chat.directory || null,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      messages: chat.messages,
      activities: chat.activities,
      running: !!chat.running,
      liveAssistant: chat.liveAssistant,
      eventSeq: chat.eventSeq,
      turnStartSeq: turnStart ? turnStart.seq : chat.eventSeq
    });
  }));

  app.delete('/api/copilot/chats/:id', wrap(async (req, res) => {
    const chat = getChat(req.params.id);
    if (chat.running) throw new HttpError(409, 'chat yang sedang berjalan tidak bisa dihapus');
    for (const [id, pending] of approvals) {
      if (pending.chatId === chat.id) pending.resolve(false);
    }
    const copilot = await getClient();
    await copilot.deleteSession(chat.sessionId);
    const session = sessions.get(chat.id);
    if (session) {
      try { await session.disconnect(); }
      catch (error) { console.error('[copilot] gagal memutus sesi chat', error); }
      sessions.delete(chat.id);
    }
    store.chats = store.chats.filter(item => item.id !== chat.id);
    saveStore();
    res.json({ ok: true });
  }));

  app.post('/api/copilot/chats/:id/messages', wrap(async (req, res) => {
    const chat = getChat(req.params.id);
    if (chat.running) throw new HttpError(409, 'Copilot masih memproses pesan sebelumnya');
    const prompt = req.body && req.body.message;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT) {
      throw new HttpError(400, 'pesan kosong atau terlalu panjang (maks 12000 karakter)');
    }
    const session = await getSession(chat);
    const message = prompt.trim();
    const previousTitle = chat.title;
    const previousUpdatedAt = chat.updatedAt;
    chat.messages.push({ role: 'user', content: message, at: Date.now() });
    if (chat.title === 'Chat baru') chat.title = message.replace(/\s+/g, ' ').slice(0, 64);
    chat.updatedAt = Date.now();
    chat.running = true;
    chat.liveAssistant = '';
    try { saveStore(); }
    catch (error) {
      chat.messages.pop();
      chat.title = previousTitle;
      chat.updatedAt = previousUpdatedAt;
      chat.running = false;
      chat.liveAssistant = '';
      throw error;
    }
    emit(chat, 'turn_start', {});
    try {
      await session.send({ prompt: message });
    } catch (error) {
      chat.running = false;
      emit(chat, 'error', { message: error.message || 'gagal mengirim pesan ke Copilot' });
      emit(chat, 'turn_end', {});
      saveStore();
      throw error;
    }
    res.status(202).json({ ok: true, running: true });
  }));

  app.post('/api/copilot/chats/:id/editor', wrap(async (req, res) => {
    const chat = getChat(req.params.id);
    if (chat.running) throw new HttpError(409, 'Copilot masih memproses pesan sebelumnya');
    const body = req.body || {};
    if (typeof body.path !== 'string' || typeof body.content !== 'string' ||
        typeof body.prompt !== 'string' || !body.prompt.trim()) {
      throw new HttpError(400, 'path, content, dan prompt wajib diisi');
    }
    if (body.mode !== undefined && body.mode !== 'patch' && body.mode !== 'full') {
      throw new HttpError(400, 'mode editor tidak valid');
    }
    if (Buffer.byteLength(body.content) > MAX_FILE || body.prompt.length > 4000) {
      throw new HttpError(413, 'file atau prompt terlalu besar');
    }
    const real = await guard(body.path);
    if (!(await fsp.stat(real)).isFile()) throw new HttpError(400, 'bukan file');
    const session = await getSession(chat);
    const instruction = body.prompt.trim();
    const mode = body.mode || 'patch';
    const message = 'Edit file ' + real + ': ' + instruction;
    const sessionPrompt = [
      'Permintaan berasal dari editor file. Jangan jalankan tools dan jangan mengubah file langsung.',
      'Path file: ' + real,
      'Instruksi pengguna:',
      instruction,
      '',
      'Isi file saat ini:',
      '<file>',
      body.content,
      '</file>',
      '',
      ...(mode === 'patch' ? [
        'Edit mode: incremental patch.',
        'Jangan mengembalikan seluruh file. Keluarkan satu JSON object per baris untuk setiap perubahan, tanpa Markdown fence atau teks lain.',
        'Format setiap baris: {"id":1,"find":"teks persis yang ada saat ini","replace":"teks pengganti"}',
        'Gunakan id integer unik berurutan mulai dari 1. find harus non-kosong, cukup spesifik dan harus cocok persis tepat satu kali di isi file yang berlaku saat patch diterapkan.',
        'Untuk menyisipkan teks, gunakan find berisi konteks yang tetap dipertahankan dan sertakan konteks itu dalam replace.',
        'Buat patch sekecil mungkin dan urutkan agar setiap find cocok setelah patch sebelumnya. Jangan sertakan penjelasan.'
      ] : [
        'Edit mode: full file.',
        'Balas hanya dengan isi lengkap file setelah perubahan, tanpa Markdown fence atau penjelasan.'
      ])
    ].join('\n');
    const previousUpdatedAt = chat.updatedAt;
    chat.messages.push({ role: 'user', content: message, at: Date.now() });
    chat.updatedAt = Date.now();
    chat.running = true;
    chat.editorTurn = true;
    chat.editorMode = mode;
    chat.liveAssistant = '';
    try { saveStore(); }
    catch (error) {
      chat.messages.pop();
      chat.updatedAt = previousUpdatedAt;
      chat.running = false;
      chat.editorTurn = false;
      chat.editorMode = null;
      chat.liveAssistant = '';
      throw error;
    }
    const after = chat.eventSeq;
    emit(chat, 'turn_start', {});
    try {
      await session.send({ prompt: sessionPrompt });
    } catch (error) {
      chat.running = false;
      chat.editorTurn = false;
      chat.editorMode = null;
      emit(chat, 'error', { message: error.message || 'gagal mengirim permintaan editor ke Copilot' });
      emit(chat, 'turn_end', {});
      saveStore();
      throw error;
    }
    res.status(202).json({ ok: true, running: true, after });
  }));

  app.get('/api/copilot/chats/:id/events', wrap(async (req, res) => {
    const chat = getChat(req.params.id);
    const after = Math.max(0, Number.parseInt(req.query.after, 10) || 0);
    res.json({
      events: chat.events.filter(event => event.seq > after),
      next: chat.eventSeq,
      running: !!chat.running
    });
  }));

  app.post('/api/copilot/chats/:id/approvals/:approvalId', wrap(async (req, res) => {
    const chat = getChat(req.params.id);
    const pending = approvals.get(req.params.approvalId);
    if (!pending || pending.chatId !== chat.id) throw new HttpError(404, 'konfirmasi tidak ditemukan atau sudah kedaluwarsa');
    if (typeof (req.body || {}).approve !== 'boolean') throw new HttpError(400, 'approve harus boolean');
    pending.resolve(req.body.approve);
    emit(chat, 'approval_result', { id: req.params.approvalId, approved: req.body.approve });
    res.json({ ok: true });
  }));

  function pruneEditorJobs() {
    const cutoff = Date.now() - EDITOR_JOB_TTL;
    for (const [id, job] of editorJobs) {
      if (job.createdAt < cutoff && job.done) editorJobs.delete(id);
    }
  }

  app.post('/api/copilot/editor', wrap(async (req, res) => {
    const body = req.body || {};
    if (typeof body.path !== 'string' || typeof body.content !== 'string' || typeof body.prompt !== 'string' || !body.prompt.trim()) {
      throw new HttpError(400, 'path, content, dan prompt wajib diisi');
    }
    if (Buffer.byteLength(body.content) > MAX_FILE || body.prompt.length > 4000) {
      throw new HttpError(413, 'file atau prompt terlalu besar');
    }
    const real = await guard(body.path);
    if (!(await fsp.stat(real)).isFile()) throw new HttpError(400, 'bukan file');
    const copilot = await requireAuthenticatedClient();
    pruneEditorJobs();
    if ([...editorJobs.values()].filter(job => !job.done).length >= 3) {
      throw new HttpError(429, 'maksimal 3 proses editor Copilot aktif');
    }
    const id = crypto.randomBytes(12).toString('hex');
    const sessionId = 'vpsacc-editor-' + crypto.randomBytes(16).toString('hex');
    const job = { id, path: real, createdAt: Date.now(), text: '', done: false, events: [], eventSeq: 0 };
    const session = await copilot.createSession({
      sessionId,
      model: 'auto',
      workingDirectory: path.dirname(real),
      systemMessage: { mode: 'append', content: editorSystemMessage },
      tools: [],
      availableTools: []
    });
    editorJobs.set(id, job);
    session.on('assistant.message_delta', event => {
      const text = event.data && event.data.deltaContent;
      if (!text) return;
      job.text += text;
      emitEditor(job, 'delta', { text });
    });
    session.on('assistant.message', event => {
      const content = event.data && event.data.content;
      if (typeof content === 'string' && content && content !== job.text) {
        job.text = content;
        emitEditor(job, 'replace', { text: content });
      }
    });
    session.on('session.idle', () => {
      job.done = true;
      emitEditor(job, 'done', { hasText: !!job.text });
      copilot.deleteSession(sessionId).catch(error => console.error('[copilot] gagal menghapus sesi editor sementara', error));
    });
    session.on('session.error', event => {
      const data = event.data || {};
      job.done = true;
      emitEditor(job, 'error', { message: String(data.message || 'Copilot mengalami error').slice(0, 1000) });
      copilot.deleteSession(sessionId).catch(error => console.error('[copilot] gagal menghapus sesi editor sementara', error));
    });
    const prompt = [
      'Path file: ' + real,
      'Instruksi pengguna:',
      body.prompt.trim(),
      '',
      'Isi file saat ini:',
      '<file>',
      body.content,
      '</file>',
      '',
      'Tulis ulang file lengkap sesuai instruksi. Balas hanya dengan isi file akhir.'
    ].join('\n');
    try {
      await session.send({ prompt });
    } catch (error) {
      job.done = true;
      emitEditor(job, 'error', { message: error.message || 'gagal mengirim instruksi ke Copilot' });
      copilot.deleteSession(sessionId).catch(stopError => console.error('[copilot] gagal menghapus sesi editor sementara', stopError));
      throw error;
    }
    res.status(202).json({ id, path: real });
  }));

  app.get('/api/copilot/editor/:id/events', wrap(async (req, res) => {
    const job = editorJobs.get(req.params.id);
    if (!job) throw new HttpError(404, 'proses editor tidak ditemukan atau kedaluwarsa');
    const after = Math.max(0, Number.parseInt(req.query.after, 10) || 0);
    res.json({ events: job.events.filter(event => event.seq > after), next: job.eventSeq, done: job.done });
  }));

  return {
    stop: async () => {
      if (loginJob && loginJob.running && loginJob.child) loginJob.child.kill('SIGTERM');
      if (client) await client.stop();
    }
  };
}

module.exports = { createCopilotApi };
