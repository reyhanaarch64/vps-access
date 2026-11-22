'use strict';

const { buildCopilotPrompt, parseCopilotMentions } = require('../mentions');
const { getQuizQuestions, publicVisualizationSpec } = require('../tools');
const { MAX_MEDIA_BYTES, mediaTypeForPath } = require('../media-store');

function registerCopilotChatRoutes(app, deps) {
  const { wrap, HttpError, guard, MAX_PROMPT, MAX_FILE, path, fsp, store, createChatRecord,
    getChat, approvals, getClient, sessions, saveStore, emit, getSession, crypto,
    assertSessionConfigReady, indexDatabase, mediaStore, tickets, TICKET_MS } = deps;
  const maxInlineMediaBytes = MAX_MEDIA_BYTES;
  const mediaTicketMs = 60 * 60 * 1000;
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
    assertSessionConfigReady();
    const chat = await createChatRecord();
    res.status(201).json({ id: chat.id, title: chat.title, messages: [], activities: [], running: false, eventSeq: 0 });
  }));

  app.post('/api/copilot/chats/for-directory', wrap(async (req, res) => {
    assertSessionConfigReady();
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
    const persistedAssistantMessages = (chat.messages || []).filter(message =>
      message.role === 'assistant' && message.turnId === chat.activeTurnId
    );
    const replayAssistantThroughSeq = chat.running
      ? [...chat.events].reverse().find(event => {
        if (event.type !== 'assistant_final' || !event.data ||
            event.data.turnId !== chat.activeTurnId) return false;
        return event.data.messageId
          ? persistedAssistantMessages.some(message => message.messageId === event.data.messageId)
          : persistedAssistantMessages.some(message => message.content === event.data.content);
      })?.seq || 0
      : 0;
    res.json({
      id: chat.id,
      title: chat.title,
      directory: chat.directory || null,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      messages: chat.messages,
      activities: chat.activities.map(activity => activity.kind === 'visualization'
        ? { ...activity, spec: publicVisualizationSpec(activity.spec) }
        : activity),
      running: !!chat.running,
      liveAssistant: chat.liveAssistant,
      eventSeq: chat.eventSeq,
      turnStartSeq: turnStart ? turnStart.seq : chat.eventSeq,
      replayAssistantThroughSeq
    });
  }));

  app.post('/api/copilot/chats/:id/visualizations/:visualizationId/quiz', wrap(async (req, res) => {
    const chat = getChat(req.params.id);
    const visualization = chat.activities.find(activity =>
      activity.kind === 'visualization' && activity.id === req.params.visualizationId
    );
    if (!visualization) throw new HttpError(404, 'visualisasi tidak ditemukan');
    const body = req.body || {};
    if (typeof body.quizId !== 'string' ||
        (!Array.isArray(body.answers) && typeof body.optionId !== 'string')) {
      throw new HttpError(400, 'quizId dan jawaban quiz wajib diisi');
    }
    const quizElements = visualization.spec && Array.isArray(visualization.spec.elements)
      ? visualization.spec.elements
      : [];
    const quiz = quizElements.find(element =>
      element.type === 'quiz' && element.id === body.quizId
    );
    if (!quiz) throw new HttpError(404, 'quiz tidak ditemukan');
    const questions = getQuizQuestions(quiz);
    const answers = Array.isArray(body.answers)
      ? body.answers
      : [{ questionId: questions[0] && questions[0].id, optionId: body.optionId }];
    if (answers.length !== questions.length) {
      throw new HttpError(400, 'semua pertanyaan quiz harus dijawab tepat satu kali');
    }
    const submitted = new Map();
    for (const answer of answers) {
      if (!answer || typeof answer !== 'object' || Array.isArray(answer) ||
          typeof answer.questionId !== 'string' || submitted.has(answer.questionId)) {
        throw new HttpError(400, 'format jawaban quiz tidak valid atau duplikat');
      }
      submitted.set(answer.questionId, answer);
    }
    if (submitted.size !== questions.length ||
        questions.some(question => !submitted.has(question.id))) {
      throw new HttpError(400, 'semua pertanyaan quiz harus dijawab tepat satu kali');
    }
    if (!indexDatabase) throw new HttpError(503, 'index database per chat belum tersedia');

    const at = Date.now();
    const visualizationKey = crypto.createHash('sha256').update(visualization.id).digest('hex').slice(0, 16);
    const recordKey = 'quiz/' + visualizationKey + '/' + quiz.id + '/' +
      at + '-' + crypto.randomBytes(6).toString('hex');
    const reviewedQuestions = questions.map(question => {
      const answer = submitted.get(question.id);
      if (question.type === 'choice') {
        const selected = question.options.find(option => option.id === answer.optionId);
        if (!selected || answer.text !== undefined) throw new HttpError(400, 'pilihan quiz tidak valid');
        const correct = question.options.find(option => option.id === question.answer);
        if (!correct) throw new HttpError(500, 'kunci jawaban quiz tidak valid');
        return {
          id: question.id,
          type: 'choice',
          question: question.question,
          options: question.options,
          correctOption: correct,
          explanation: question.explanation || '',
          points: question.points || 1,
          userAnswer: { id: selected.id, label: selected.label }
        };
      }
      if (question.type !== 'essay' || typeof answer.text !== 'string' ||
          !answer.text.trim() || answer.text.length > 3000 || answer.optionId !== undefined) {
        throw new HttpError(400, 'jawaban essay wajib berupa teks 1-3000 karakter');
      }
      if (!question.rubric && !question.expectedAnswer) {
        throw new HttpError(500, 'rubrik quiz essay tidak valid');
      }
      return {
        id: question.id,
        type: 'essay',
        question: question.question,
        rubric: question.rubric,
        expectedAnswer: question.expectedAnswer,
        points: question.points || 1,
        userAnswer: answer.text.trim()
      };
    });
    const result = {
      quizId: quiz.id,
      title: quiz.title || '',
      answers: reviewedQuestions.map(question => ({
        questionId: question.id,
        type: question.type,
        answer: question.userAnswer
      })),
      submittedAt: at,
      recordKey
    };
    await indexDatabase.put(chat.id, recordKey, JSON.stringify({
      type: 'quiz_submission',
      quizId: quiz.id,
      title: result.title,
      submittedAt: at,
      questions: reviewedQuestions
    }));
    const activity = {
      kind: 'visualization_quiz_result',
      id: crypto.randomBytes(12).toString('hex'),
      visualizationId: visualization.id,
      quizId: quiz.id,
      result,
      startedAt: at
    };
    const previousActivities = chat.activities;
    const previousUpdatedAt = chat.updatedAt;
    chat.activities = [...chat.activities, activity].slice(-1000);
    chat.updatedAt = at;
    try { saveStore(); }
    catch (error) {
      chat.activities = previousActivities;
      chat.updatedAt = previousUpdatedAt;
      try { await indexDatabase.remove(chat.id, recordKey); }
      catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'hasil quiz gagal disimpan dan rollback index database juga gagal');
      }
      throw error;
    }
    emit(chat, 'visualization_quiz_result', {
      visualizationId: visualization.id,
      quizId: quiz.id,
      result
    });
    res.json({ result });
  }));

  app.post('/api/copilot/chats/:id/visualizations/:visualizationId/assets/:assetId/ticket', wrap(async (req, res) => {
    const chat = getChat(req.params.id);
    const visualization = chat.activities.find(activity =>
      activity.kind === 'visualization' && activity.id === req.params.visualizationId
    );
    if (!visualization) throw new HttpError(404, 'visualisasi tidak ditemukan');
    const elements = visualization.spec && Array.isArray(visualization.spec.elements)
      ? visualization.spec.elements
      : [];
    const asset = elements.find(element =>
      ['download', 'media'].includes(element.type) && element.assetId === req.params.assetId
    );
    if (!asset) throw new HttpError(404, 'asset visualisasi tidak ditemukan');
    if (!tickets || !Number.isSafeInteger(TICKET_MS) || TICKET_MS < 1) {
      throw new HttpError(503, 'tiket media visualisasi belum tersedia');
    }

    let filePath;
    if (asset.type === 'media' && asset.assetSource === 'cache') {
      if (!mediaStore) throw new HttpError(503, 'cache media visualisasi belum tersedia');
      const cached = await mediaStore.getAsset(chat.id, asset.assetId);
      if (!cached || cached.contentType !== asset.mediaType) {
        throw new HttpError(404, 'media visualisasi sudah tidak tersedia');
      }
      filePath = cached.filePath;
    } else {
      if (typeof asset.filePath !== 'string') throw new HttpError(404, 'file visualisasi tidak tersedia');
      filePath = await guard(asset.filePath);
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) throw new HttpError(404, 'asset visualisasi bukan file');
      if (asset.type === 'media') {
        const contentType = mediaTypeForPath(filePath);
        if (!contentType || contentType !== asset.mediaType || stat.size > maxInlineMediaBytes) {
          throw new HttpError(404, 'jenis media visualisasi tidak didukung');
        }
      }
    }
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new HttpError(404, 'asset visualisasi bukan file');
    if (asset.type === 'media' && stat.size > maxInlineMediaBytes) {
      throw new HttpError(404, 'ukuran media visualisasi melewati batas');
    }
    let ticketId;
    do { ticketId = crypto.randomBytes(16).toString('hex'); }
    while (tickets.has(ticketId));
    tickets.set(ticketId, {
      real: filePath,
      inline: asset.type === 'media',
      exp: Date.now() + (asset.type === 'media' ? Math.max(TICKET_MS, mediaTicketMs) : TICKET_MS)
    });
    res.json({ url: '/dl/' + ticketId });
  }));

  app.delete('/api/copilot/chats/:id', wrap(async (req, res) => {
    assertSessionConfigReady();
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
    if (indexDatabase) await indexDatabase.deleteChat(chat.id);
    if (mediaStore) await mediaStore.deleteChat(chat.id);
    res.json({ ok: true });
  }));

  app.post('/api/copilot/chats/:id/messages', wrap(async (req, res) => {
    assertSessionConfigReady();
    const chat = getChat(req.params.id);
    if (chat.running) throw new HttpError(409, 'Copilot masih memproses pesan sebelumnya');
    const prompt = req.body && req.body.message;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT) {
      throw new HttpError(400, 'pesan kosong atau terlalu panjang (maks 12000 karakter)');
    }
    const message = prompt.trim();
    let directives;
    try { directives = parseCopilotMentions(message, store.mcpServers); }
    catch (error) { throw new HttpError(400, error.message); }
    const session = await getSession(chat);
    assertSessionConfigReady();
    const previousTitle = chat.title;
    const previousUpdatedAt = chat.updatedAt;
    chat.messages.push({ role: 'user', content: message, at: Date.now() });
    if (chat.title === 'Chat baru') chat.title = message.replace(/\s+/g, ' ').slice(0, 64);
    chat.updatedAt = Date.now();
    chat.running = true;
    chat.liveAssistant = '';
    chat.activeTurnId = crypto.randomBytes(16).toString('hex');
    chat.activeMcpServerRestriction = directives.mcpServers;
    try { saveStore(); }
    catch (error) {
      chat.messages.pop();
      chat.title = previousTitle;
      chat.updatedAt = previousUpdatedAt;
      chat.running = false;
      chat.liveAssistant = '';
      chat.activeTurnId = null;
      chat.activeMcpServerRestriction = [];
      throw error;
    }
    emit(chat, 'turn_start', {});
    try {
      await session.send({ prompt: buildCopilotPrompt(message, directives) });
    } catch (error) {
      chat.running = false;
      chat.liveAssistant = '';
      chat.activeTurnId = null;
      chat.activeMcpServerRestriction = [];
      emit(chat, 'error', { message: error.message || 'gagal mengirim pesan ke Copilot' });
      emit(chat, 'turn_end', {});
      saveStore();
      throw error;
    }
    res.status(202).json({ ok: true, running: true });
  }));

  app.post('/api/copilot/chats/:id/editor', wrap(async (req, res) => {
    assertSessionConfigReady();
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
    assertSessionConfigReady();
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
    const body = req.body || {};
    if (typeof body.approve !== 'boolean') throw new HttpError(400, 'approve harus boolean');
    if (body.rememberReadOnly !== undefined && typeof body.rememberReadOnly !== 'boolean') {
      throw new HttpError(400, 'rememberReadOnly harus boolean');
    }
    if (body.rememberReadOnly && (!body.approve || pending.kind !== 'mcp')) {
      throw new HttpError(400, 'izin tersimpan hanya tersedia untuk pemanggilan MCP yang disetujui');
    }
    if (body.rememberReadOnly && pending.canRememberReadOnly !== true) {
      throw new HttpError(400, 'izin otomatis hanya tersedia untuk panggilan read-only');
    }
    pending.resolve(body.approve, body.rememberReadOnly === true);
    emit(chat, 'approval_result', { id: req.params.approvalId, approved: body.approve });
    res.json({ ok: true });
  }));
}

module.exports = registerCopilotChatRoutes;
