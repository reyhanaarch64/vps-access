function setActiveCopilotChat(id) {
  const next = id || null;
  if (CP.active !== next) {
    CP.pendingFiles = [];
    renderCopilotPendingFiles();
    revokeCopilotFileUrls();
  }
  CP.active = next;
  if (CP.active) LS.set('vpsacc_copilot_active', CP.active);
  else LS.del('vpsacc_copilot_active');
}

function copilotScroll() {
  const box = $('#copilotMessages');
  box.scrollTop = box.scrollHeight;
}
function copilotDiagramNode(source) {
  const diagram = h('figure', 'copilot-diagram');
  const output = h('div', 'copilot-diagram-output');
  output.setAttribute('role', 'img');
  output.setAttribute('aria-label', 'Diagram Mermaid');
  const sourceDetails = h('details', 'copilot-diagram-source');
  const sourceCode = h('pre');
  sourceCode.textContent = source;
  sourceDetails.append(h('summary', null, 'Lihat kode Mermaid'), sourceCode);
  diagram.append(output, sourceDetails);

  if (!source.trim() || source.length > 12000 || source.split(/\r?\n/).length > 200) {
    output.append(h('div', 'copilot-diagram-error', 'Diagram kosong atau terlalu besar untuk dirender.'));
    return diagram;
  }
  if (typeof window.renderCopilotMermaid !== 'function' || !window.DOMPurify) {
    output.append(h('div', 'copilot-diagram-error', 'Renderer Mermaid tidak tersedia; buka kode sumber untuk melihat diagram.'));
    return diagram;
  }

  output.append(h('div', 'copilot-diagram-loading', 'Memuat diagram…'));
  window.renderCopilotMermaid('copilotMermaid' + (++copilotDiagramSeq), source)
    .then(result => {
      if (!diagram.isConnected) return;
      if (!result || typeof result.svg !== 'string') throw new Error('hasil SVG tidak valid');
      const clean = window.DOMPurify.sanitize(result.svg, {
        USE_PROFILES: { svg: true, svgFilters: true }
      });
      const template = document.createElement('template');
      template.innerHTML = clean;
      const svg = template.content.querySelector('svg');
      if (!svg) throw new Error('SVG diagram kosong');
      svg.querySelectorAll('a, foreignObject, image').forEach(element => element.remove());
      svg.querySelectorAll('*').forEach(element => {
        ['href', 'xlink:href'].forEach(attribute => {
          const value = element.getAttribute(attribute);
          if (value && !value.startsWith('#')) element.removeAttribute(attribute);
        });
      });
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Diagram Mermaid');
      output.replaceChildren(svg);
    })
    .catch(error => {
      if (!diagram.isConnected) return;
      output.replaceChildren(h('div', 'copilot-diagram-error',
        'Diagram gagal dirender. Lu masih bisa lihat kode sumber di bawah.'));
      console.warn('[copilot] diagram Mermaid gagal dirender', error);
    });
  return diagram;
}
function copilotSvgNode(source) {
  if (typeof window.renderCopilotSvg !== 'function') {
    return h('div', 'copilot-diagram-error', 'Renderer SVG tidak tersedia.');
  }
  return window.renderCopilotSvg(source);
}
function copilotHtmlRenderNode(source, height) {
  if (typeof window.renderCopilotHtml !== 'function') {
    return h('div', 'copilot-diagram-error', 'Renderer HTML preview tidak tersedia.');
  }
  return window.renderCopilotHtml(source, height);
}
function enhanceCopilotCodeBlocks(body, options = {}) {
  body.querySelectorAll('pre').forEach(pre => {
    const code = pre.querySelector('code');
    if (!code) return;

    const source = code.textContent || '';
    if (options.renderDiagrams !== false && code.classList.contains('language-mermaid')) {
      pre.replaceWith(copilotDiagramNode(source));
      return;
    }
    const languageClass = [...code.classList].find(name => name.startsWith('language-'));
    const language = languageClass && languageClass.slice('language-'.length).toLowerCase();
    let highlightedLanguage = '';
    if (language && window.hljs && window.hljs.getLanguage(language)) {
      try {
        const highlighted = window.hljs.highlight(source, { language, ignoreIllegals: true });
        code.innerHTML = highlighted.value;
        code.classList.add('hljs');
        highlightedLanguage = window.hljs.getLanguage(language).name || language;
      }
      catch (error) { console.warn('[copilot] syntax highlighting gagal', error); }
    }
    const lineCount = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
    const wrapper = h('div', 'copilot-code-block');
    const toolbar = h('div', 'copilot-code-toolbar');
    if (highlightedLanguage) {
      toolbar.append(h('span', 'copilot-code-language', highlightedLanguage));
    }
    const copy = h('button', 'copilot-code-button');
    copy.type = 'button';
    copy.title = 'Salin kode';
    copy.setAttribute('aria-label', 'Salin kode');
    copy.append(ic('content_copy'), h('span', null, 'Salin'));
    copy.onclick = async () => {
      copy.disabled = true;
      try {
        await copyText(source);
        copy.lastChild.textContent = 'Tersalin';
        setTimeout(() => { copy.lastChild.textContent = 'Salin'; }, 1400);
      } catch (error) {
        toast('Gagal menyalin kode', 'err');
      } finally {
        copy.disabled = false;
      }
    };
    toolbar.append(copy);

    if (lineCount > 50) {
      pre.classList.add('copilot-code-collapsed');
      const toggle = h('button', 'copilot-code-button copilot-code-toggle', 'Lihat selengkapnya');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.onclick = () => {
        const expanded = pre.classList.contains('copilot-code-collapsed');
        pre.classList.toggle('copilot-code-collapsed', !expanded);
        toggle.textContent = expanded ? 'Tutup' : 'Lihat selengkapnya';
        toggle.setAttribute('aria-expanded', String(expanded));
      };
      toolbar.append(toggle);
    }

    pre.parentNode.insertBefore(wrapper, pre);
    wrapper.append(toolbar, pre);
  });
}
function renderCopilotMarkdown(body, text, options = {}) {
  body.replaceChildren();
  try {
    if (window.marked && typeof window.marked.parse === 'function' && window.DOMPurify) {
      const html = window.marked.parse(text, { gfm: true });
      body.innerHTML = window.DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
      enhanceCopilotCodeBlocks(body, options);
    } else {
      body.textContent = text || '';
    }
  } catch (e) {
    body.textContent = text || '';
  }
}
const copilotFollowupsMarker = '<!-- copilot-followups:';
function copilotAssistantVisibleText(text) {
  const markerIndex = text.indexOf(copilotFollowupsMarker);
  if (markerIndex >= 0) return text.slice(0, markerIndex).trimEnd();
  for (let length = Math.min(text.length, copilotFollowupsMarker.length - 1); length > 0; length--) {
    if (text.endsWith(copilotFollowupsMarker.slice(0, length))) {
      return text.slice(0, -length).trimEnd();
    }
  }
  return text;
}
function copilotAssistantFollowups(text) {
  const markerIndex = text.lastIndexOf(copilotFollowupsMarker);
  if (markerIndex < 0) return { content: text, suggestions: [] };
  const content = text.slice(0, markerIndex).trimEnd();
  const metadata = text.slice(markerIndex).match(/^<!-- copilot-followups:\s*(\[[\s\S]*?\])\s*-->\s*$/);
  if (!metadata) return { content, suggestions: [] };
  try {
    const suggestions = JSON.parse(metadata[1]);
    if (!Array.isArray(suggestions)) return { content, suggestions: [] };
    const unique = [...new Set(suggestions
      .filter(item => typeof item === 'string')
      .map(item => item.trim())
      .filter(item => item && item.length <= 160))].slice(0, 3);
    return { content, suggestions: unique };
  } catch (error) {
    return { content, suggestions: [] };
  }
}
function renderCopilotAssistantResponse(body, text, final = false) {
  const result = final
    ? copilotAssistantFollowups(text)
    : { content: copilotAssistantVisibleText(text), suggestions: [] };
  renderCopilotMarkdown(body, result.content);
  if (!result.suggestions.length) return;
  const followups = h('div', 'copilot-followups-message');
  const list = h('div', 'copilot-followups');
  result.suggestions.forEach(suggestion => {
    const button = h('button', 'copilot-followup', suggestion);
    button.type = 'button';
    button.addEventListener('click', () => {
      submitCopilotMessage(suggestion);
    });
    list.append(button);
  });
  followups.append(list);
  const message = body.closest('.copilot-message');
  const messages = $('#copilotMessages');
  if (message && message.parentElement === messages) messages.insertBefore(followups, message.nextSibling);
  else body.append(followups);
}
function appendCopilotMarkdown(body, text) {
  if (!text) return;
  const segment = h('div', 'copilot-markdown-segment');
  renderCopilotAssistantResponse(segment, text, true);
  body.append(segment);
}
function appendCopilotUserText(body, text) {
  const pattern = /@visualize\b|@search\b|@memory\b|@mcp\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}/gi;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    body.append(document.createTextNode(text.slice(offset, match.index)));
    body.append(h('span', 'copilot-mention-badge', match[0]));
    offset = match.index + match[0].length;
  }
  body.append(document.createTextNode(text.slice(offset)));
}
function renderCopilotUserMessage(body, text) {
  const fences = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  let offset = 0;
  for (const match of text.matchAll(fences)) {
    appendCopilotUserText(body, text.slice(offset, match.index));
    const pre = h('pre');
    const code = h('code');
    const language = match[1].trim().split(/\s+/, 1)[0].toLowerCase();
    if (language && /^[a-zA-Z0-9_+#.-]{1,32}$/.test(language)) {
      code.classList.add('language-' + language);
    }
    code.textContent = match[2];
    pre.append(code);
    body.append(pre);
    offset = match.index + match[0].length;
  }
  appendCopilotUserText(body, text.slice(offset));
  enhanceCopilotCodeBlocks(body, { renderDiagrams: false });
}
function appendCopilotWebSources(body, sources, id) {
  body.replaceChildren();
  if (!Array.isArray(sources) || !sources.length) {
    body.append(h('div', 'copilot-note', 'Tidak ada situs yang berhasil diambil.'));
    return;
  }
  const row = h('div', 'copilot-web-sources');
  row.setAttribute('aria-label', 'Situs yang dikunjungi');
  if (id) row.dataset.webSearchId = id;
  sources.slice(0, 5).forEach(source => {
    if (!source || typeof source.url !== 'string' || typeof source.host !== 'string') return;
    let url;
    try { url = new URL(source.url); }
    catch { return; }
    if (!['http:', 'https:'].includes(url.protocol)) return;
    const pill = h('a', 'copilot-web-source');
    pill.href = url.href;
    pill.target = '_blank';
    pill.rel = 'noopener noreferrer';
    pill.title = (source.title || source.host) + '\n' + url.href;
    pill.setAttribute('aria-label', 'Situs: ' + source.host);
    if (typeof source.favicon === 'string' &&
        /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/i.test(source.favicon)) {
      const favicon = h('img', 'copilot-web-favicon');
      favicon.alt = '';
      favicon.loading = 'lazy';
      favicon.src = source.favicon;
      favicon.onerror = () => favicon.replaceWith(ic('language'));
      pill.append(favicon);
    } else {
      pill.append(ic('language'));
    }
    pill.append(h('span', null, source.host));
    row.append(pill);
  });
  if (row.childElementCount) body.append(row);
}
const copilotVisualizationIconPattern = /^[a-z][a-z0-9_]{0,47}$/;
const copilotVisualizationAnimations = new Set(['pulse', 'float', 'spin', 'bounce', 'glow', 'shimmer']);
function decorateCopilotVisualizationElement(node, element) {
  if (typeof element.id === 'string') node.dataset.vizKey = element.id;
  if (copilotVisualizationAnimations.has(element.animation)) {
    node.classList.add('copilot-visualization-motion-' + element.animation);
  }
  return node;
}
function isCopilotVisualizationIcon(name) {
  return typeof name === 'string' && copilotVisualizationIconPattern.test(name);
}
function updateCopilotQuizResult(card, result) {
  const quiz = [...card.querySelectorAll('.copilot-visualization-quiz')]
    .find(element => element.dataset.quizId === result.quizId);
  if (!quiz) return;
  quiz.dataset.submitted = 'true';
  $$('input, textarea, button.copilot-quiz-submit', quiz).forEach(element => { element.disabled = true; });
  (Array.isArray(result.answers) ? result.answers : []).forEach(answer => {
    if (answer.type === 'essay' && typeof answer.answer === 'string') {
      const input = [...quiz.querySelectorAll('textarea[data-question-id]')]
        .find(item => item.dataset.questionId === answer.questionId);
      if (input) input.value = answer.answer;
    } else if (answer.type === 'choice' && answer.answer && typeof answer.answer.id === 'string') {
      const input = [...quiz.querySelectorAll('input[type="radio"][data-question-id]')]
        .find(item => item.dataset.questionId === answer.questionId && item.value === answer.answer.id);
      if (input) input.checked = true;
    }
  });
  const box = $('.copilot-quiz-result', quiz);
  box.replaceChildren();
  if (typeof result.isCorrect === 'boolean') {
    box.append(h('strong', result.isCorrect ? 'correct' : 'incorrect',
      result.isCorrect ? 'jawaban lu benar' : 'jawaban yang benar: ' + result.correctOption));
    if (result.explanation) box.append(h('p', null, result.explanation));
  } else {
    const count = Array.isArray(result.answers) ? result.answers.length : 0;
    box.append(h('strong', null, 'jawaban terkirim · ' + count + ' pertanyaan siap direview'));
  }
  if (!result.recordKey) return;
  box.append(h('small', null, 'jawaban tersimpan di index database chat'));
  const ask = h('button', 'btn secondary copilot-quiz-ask', 'bahas hasil dengan Copilot');
  ask.type = 'button';
  ask.onclick = async () => {
    const sent = await submitCopilotMessage(
      'baca seluruh record quiz dari index_database dengan key "' + result.recordKey +
        '"; jika get mengembalikan hasMore, lanjutkan dengan nextOffset sampai record lengkap. ' +
        'review setiap jawaban berdasarkan kunci dan rubrik; beri skor per pertanyaan, total skor, alasan singkat, dan saran perbaikan. nilai essay berdasarkan makna, bukan kecocokan teks persis.',
      { clearInput: false }
    );
    if (sent) {
      ask.textContent = 'review diminta';
      ask.disabled = true;
    }
  };
  box.append(ask);
}
function updateCopilotInteractionResult(card, result) {
  const form = [...card.querySelectorAll('.copilot-visualization-form')]
    .find(element => element.dataset.formId === result.formId);
  if (!form) return;
  form.dataset.submitted = 'true';
  $$('input, textarea, button', form).forEach(element => { element.disabled = true; });
  const box = $('.copilot-interaction-result', form);
  box.replaceChildren();
  if (result.action === 'save_to_index') {
    box.append(h('strong', null, 'jawaban tersimpan di index database.'));
  } else if (result.action === 'send_and_save') {
    box.append(h('strong', null, 'jawaban dikirim ke chat dan tersimpan.'));
  } else {
    box.append(h('strong', null, 'jawaban dikirim ke chat.'));
  }
  if (result.recordKey) {
    box.append(h('small', null, 'copilot bisa membacanya saat lu minta · key: ' + result.recordKey));
  }
}
function getCopilotQuizQuestions(element) {
  if (Array.isArray(element.questions)) return element.questions;
  if (typeof element.question === 'string' && Array.isArray(element.options)) {
    return [{
      id: 'question-1',
      type: 'choice',
      question: element.question,
      options: element.options
    }];
  }
  return [];
}
function createCopilotQuizNode(card, element) {
  const quiz = h('section', 'copilot-visualization-quiz');
  quiz.dataset.quizId = element.id;
  if (element.title) quiz.append(h('strong', 'copilot-quiz-title', element.title));
  const questions = getCopilotQuizQuestions(element);
  questions.forEach((question, index) => {
    const block = h('fieldset', 'copilot-quiz-question-block');
    block.append(h('legend', 'copilot-quiz-question', (index + 1) + '. ' + question.question));
    if (question.type === 'essay') {
      const answer = h('textarea', 'copilot-quiz-essay');
      answer.dataset.questionId = question.id;
      answer.maxLength = 3000;
      answer.rows = 4;
      answer.placeholder = 'tulis jawaban lu di sini...';
      block.append(answer);
    } else {
      const options = h('div', 'copilot-quiz-options');
      const radioName = 'copilot-quiz-' + Math.random().toString(36).slice(2);
      (question.options || []).forEach(option => {
        const label = h('label', 'copilot-quiz-option');
        const input = h('input');
        input.type = 'radio';
        input.name = radioName;
        input.value = option.id;
        input.dataset.questionId = question.id;
        label.append(input, h('span', null, option.label));
        options.append(label);
      });
      block.append(options);
    }
    quiz.append(block);
  });
  const submit = h('button', 'btn copilot-quiz-submit', 'kirim semua jawaban');
  submit.type = 'button';
  const result = h('div', 'copilot-quiz-result');
  submit.onclick = async () => {
    const answers = questions.map(question => {
      if (question.type === 'essay') {
        const input = [...quiz.querySelectorAll('textarea[data-question-id]')]
          .find(item => item.dataset.questionId === question.id);
        return { questionId: question.id, text: input ? input.value : '' };
      }
      const selected = [...quiz.querySelectorAll('input[type="radio"]:checked')]
        .find(item => item.dataset.questionId === question.id);
      return { questionId: question.id, optionId: selected ? selected.value : '' };
    });
    if (answers.some(answer => !(answer.text ? answer.text.trim() : answer.optionId))) {
      result.replaceChildren(h('small', 'copilot-quiz-hint', 'jawab semua pertanyaan dulu.'));
      return;
    }
    if (!CP.active) return;
    submit.disabled = true;
    try {
      const response = await api(
        'POST',
        '/copilot/chats/' + encodeURIComponent(CP.active) +
          '/visualizations/' + encodeURIComponent(card.dataset.visualizationId) + '/quiz',
        { quizId: element.id, answers }
      );
      updateCopilotQuizResult(card, response.result);
      const ask = $('.copilot-quiz-ask', quiz);
      if (ask) ask.click();
    } catch (error) {
      toast(error.message || 'jawaban kuis gagal disimpan', 'err');
      submit.disabled = false;
    } finally {
      if (quiz.dataset.submitted !== 'true') submit.disabled = false;
    }
  };
  quiz.append(submit, result);
  return decorateCopilotVisualizationElement(quiz, element);
}
function createCopilotInteractionFormNode(card, element) {
  const form = h('section', 'copilot-visualization-form');
  form.dataset.formId = element.id;
  if (element.title) form.append(h('strong', 'copilot-interaction-title', element.title));
  if (element.description) form.append(h('p', 'copilot-interaction-description', element.description));
  const controls = [];
  (element.fields || []).forEach(field => {
    const block = h('fieldset', 'copilot-interaction-field');
    block.dataset.fieldId = field.id;
    if (field.type === 'single_choice' || field.type === 'multiple_choice') {
      block.append(h('legend', 'copilot-interaction-label', field.label || ''));
      const options = h('div', 'copilot-interaction-options');
      const inputType = field.type === 'single_choice' ? 'radio' : 'checkbox';
      const name = 'copilot-form-' + Math.random().toString(36).slice(2);
      (field.options || []).forEach(option => {
        const label = h('label', 'copilot-interaction-option');
        const input = h('input');
        input.type = inputType;
        input.name = name;
        input.value = option.id;
        input.required = inputType === 'radio' && field.required === true;
        label.append(input, h('span', null, option.label));
        options.append(label);
      });
      block.append(options);
    } else {
      const label = h('label', 'copilot-interaction-label', field.label || '');
      const input = h(field.type === 'textarea' ? 'textarea' : 'input', 'copilot-interaction-text');
      if (field.type === 'text') input.type = 'text';
      input.maxLength = Math.max(1, Math.min(3000, Number(field.maxLength) || 3000));
      input.required = field.required !== false;
      input.placeholder = field.placeholder || '';
      if (field.type === 'textarea') input.rows = 3;
      label.append(input);
      block.append(label);
    }
    controls.push({ field, block });
    form.append(block);
  });
  const buttons = h('div', 'copilot-interaction-buttons');
  const result = h('div', 'copilot-interaction-result');
  const resetFields = () => {
    controls.forEach(({ block }) => {
      $$('input, textarea', block).forEach(input => {
        if (input.type === 'radio' || input.type === 'checkbox') input.checked = false;
        else input.value = '';
      });
    });
    result.replaceChildren();
  };
  (element.buttons || []).forEach(action => {
    const button = h('button', 'btn' + (action.action === 'reset' ? ' secondary' : ''),
      action.label || 'kirim');
    button.type = 'button';
    button.classList.add('copilot-interaction-submit');
    button.onclick = async () => {
      if (action.action === 'reset') {
        resetFields();
        return;
      }
      if (form.dataset.submitted === 'true' || !CP.active || CP.busy || CP.uploadingFiles) return;
      const values = Object.create(null);
      controls.forEach(({ field, block }) => {
        if (field.type === 'text' || field.type === 'textarea') {
          values[field.id] = $('input, textarea', block).value;
        } else if (field.type === 'single_choice') {
          const selected = $('input[type="radio"]:checked', block);
          if (selected) values[field.id] = selected.value;
        } else {
          values[field.id] = $$('input[type="checkbox"]:checked', block).map(input => input.value);
        }
      });
      const chatId = CP.active;
      CP.busy = true;
      updateCopilotControls();
      button.disabled = true;
      result.replaceChildren();
      try {
        const response = await api(
          'POST',
          '/copilot/chats/' + encodeURIComponent(chatId) +
            '/visualizations/' + encodeURIComponent(card.dataset.visualizationId) +
            '/interactions/' + encodeURIComponent(element.id) + '/submit',
          { buttonId: action.id, values, timezoneOffset: new Date().getTimezoneOffset() }
        );
        updateCopilotInteractionResult(card, response.result || {});
        if (response.running) {
          const chat = CP.chats.find(item => item.id === chatId);
          if (chat) chat.running = true;
          updateCopilotControls();
          if (CP.active === chatId) await loadCopilotChat(chatId, { quiet: true });
        }
      } catch (error) {
        toast(error.message || 'jawaban interaksi gagal dikirim', 'err');
        button.disabled = false;
      } finally {
        CP.busy = false;
        updateCopilotControls();
      }
    };
    buttons.append(button);
  });
  form.append(buttons, result);
  return decorateCopilotVisualizationElement(form, element);
}
function copilotVisualizationAssetTicket(card, element) {
  if (!CP.active || !element.assetId || !card.dataset.visualizationId) {
    return Promise.reject(new Error('asset visualisasi tidak valid'));
  }
  return api(
    'POST',
    '/copilot/chats/' + encodeURIComponent(CP.active) +
      '/visualizations/' + encodeURIComponent(card.dataset.visualizationId) +
      '/assets/' + encodeURIComponent(element.assetId) + '/ticket',
    {}
  ).then(ticket => {
    let url;
    try { url = new URL(ticket.url, window.location.origin); }
    catch { throw new Error('url asset visualisasi tidak valid'); }
    if (url.origin !== window.location.origin || !/^\/dl\/[a-f0-9]{32}$/.test(url.pathname)) {
      throw new Error('url asset visualisasi tidak valid');
    }
    return { ...ticket, url: url.href };
  });
}
function copilotVisualizationNode(spec, id) {
  const card = h('section', 'copilot-visualization');
  if (id) card.dataset.visualizationId = id;
  const heading = h('div', 'copilot-visualization-heading');
  if (!spec || typeof spec.title !== 'string' || !Array.isArray(spec.elements) || spec.elements.length > 24) {
    card.append(h('div', 'copilot-visualization-pending', 'Visualisasi tidak dapat ditampilkan.'));
    return card;
  }
  if (isCopilotVisualizationIcon(spec.icon)) {
    heading.append(ic(spec.icon));
  }
  heading.append(h('strong', null, spec.title));
  card.append(heading);
  if (spec.description) card.append(h('p', 'copilot-visualization-description', spec.description));
  const content = h('div', 'copilot-visualization-content');
  let metricGrid = null;
  const tone = value => ['neutral', 'success', 'warning', 'danger', 'accent'].includes(value) ? value : 'accent';
  const icon = (parent, name) => {
    if (isCopilotVisualizationIcon(name)) parent.append(ic(name));
  };
  (spec.elements || []).forEach(element => {
    if (!element || typeof element !== 'object') return;
    if (element.type === 'metric') {
      if (!metricGrid) {
        metricGrid = h('div', 'copilot-visualization-metrics');
        content.append(metricGrid);
      }
      const metric = h('div', 'copilot-visualization-metric tone-' + tone(element.tone));
      if (typeof element.id === 'string') metric.dataset.vizKey = element.id;
      metric.dataset.unit = element.unit || '';
      const label = h('div', 'copilot-visualization-metric-label');
      icon(label, element.icon);
      label.append(h('span', null, element.label || ''));
      metric.append(label);
      const value = h('strong', 'copilot-visualization-metric-value', String(element.value ?? ''));
      value.append(document.createTextNode(element.unit || ''));
      metric.append(value);
      metricGrid.append(decorateCopilotVisualizationElement(metric, element));
      return;
    }
    metricGrid = null;
    if (element.type === 'heading') {
      content.append(decorateCopilotVisualizationElement(h('h4', 'copilot-visualization-section', element.text || ''), element));
    } else if (element.type === 'text') {
      const text = h(element.markdown ? 'div' : 'p',
        element.markdown ? 'copilot-visualization-markdown' : 'copilot-visualization-text');
      if (element.markdown) renderCopilotMarkdown(text, element.text || '');
      else text.textContent = element.text || '';
      content.append(decorateCopilotVisualizationElement(text, element));
    } else if (element.type === 'diagram') {
      content.append(decorateCopilotVisualizationElement(copilotDiagramNode(element.code || ''), element));
    } else if (element.type === 'svg') {
      content.append(decorateCopilotVisualizationElement(copilotSvgNode(element.code || ''), element));
    } else if (element.type === 'html_render') {
      content.append(decorateCopilotVisualizationElement(
        copilotHtmlRenderNode(element.html || '', element.height), element));
    } else if (element.type === 'rich_text') {
      const line = h('p', 'copilot-visualization-rich-text');
      (element.parts || []).forEach(part => {
        if (part.type === 'text') line.append(document.createTextNode(part.text || ''));
        else if (part.type === 'icon' && isCopilotVisualizationIcon(part.icon)) {
          const symbol = ic(part.icon);
          symbol.classList.add('copilot-visualization-inline-icon');
          symbol.setAttribute('aria-label', part.icon.replace(/_/g, ' '));
          line.append(symbol);
        }
      });
      content.append(decorateCopilotVisualizationElement(line, element));
    } else if (element.type === 'icon') {
      const item = h('div', 'copilot-visualization-icon');
      icon(item, element.icon);
      if (element.text) item.append(h('span', null, element.text));
      content.append(decorateCopilotVisualizationElement(item, element));
    } else if (element.type === 'motion') {
      const item = h('div', 'copilot-visualization-motion');
      icon(item, element.icon);
      if (element.text) item.append(h('span', null, element.text));
      content.append(decorateCopilotVisualizationElement(item, element));
    } else if (element.type === 'divider') {
      content.append(decorateCopilotVisualizationElement(h('div', 'copilot-visualization-divider'), element));
    } else if (element.type === 'progress') {
      const row = h('div', 'copilot-visualization-progress');
      if (typeof element.id === 'string') row.dataset.vizKey = element.id;
      row.dataset.max = String(element.max ?? 100);
      row.dataset.unit = element.unit || '';
      const label = h('div', 'copilot-visualization-row');
      label.append(h('span', null, element.label || ''));
      const valueLabel = h('span', 'copilot-visualization-progress-value',
        String(element.value ?? 0) + (element.unit || '') + ' / ' + String(element.max ?? 100) + (element.unit || ''));
      label.append(valueLabel);
      const track = h('div', 'copilot-visualization-track');
      const fill = h('div', 'copilot-visualization-fill tone-' + tone(element.tone));
      const max = Number(element.max) > 0 ? Number(element.max) : 100;
      fill.style.width = Math.max(0, Math.min(100, Number(element.value) / max * 100)) + '%';
      track.append(fill);
      row.append(label, track);
      content.append(decorateCopilotVisualizationElement(row, element));
    } else if (element.type === 'status') {
      const row = h('div', 'copilot-visualization-status');
      const label = h('span', 'copilot-visualization-status-label');
      icon(label, element.icon);
      label.append(h('span', null, element.label || ''));
      row.append(label, h('span', 'copilot-visualization-badge tone-' + tone(element.tone), element.value || ''));
      content.append(decorateCopilotVisualizationElement(row, element));
    } else if (element.type === 'chart' && Array.isArray(element.labels) && Array.isArray(element.values)) {
      const chart = h('div', 'copilot-visualization-chart');
      chart.append(h('h4', 'copilot-visualization-section', element.title || 'Grafik'));
      const max = Math.max(1, ...element.values.map(value => Number(value) || 0));
      element.labels.slice(0, 12).forEach((labelText, index) => {
        const row = h('div', 'copilot-visualization-chart-row');
        const details = h('div', 'copilot-visualization-row');
        details.append(h('span', null, String(labelText)), h('span', null, String(element.values[index] ?? '')));
        const track = h('div', 'copilot-visualization-track');
        const fill = h('div', 'copilot-visualization-fill tone-' + tone(element.tone));
        fill.style.width = Math.max(0, Math.min(100, Number(element.values[index]) / max * 100)) + '%';
        track.append(fill);
        row.append(details, track);
        chart.append(row);
      });
      content.append(decorateCopilotVisualizationElement(chart, element));
    } else if (element.type === 'pie' && Array.isArray(element.labels) && Array.isArray(element.values)) {
      const layout = h('div', 'copilot-visualization-pie-layout');
      const colors = ['#4f8cff', '#42b883', '#ffb547', '#f16b7a', '#9b7cf6', '#32b7c9', '#ec77c0', '#8e9aa8'];
      const total = element.values.reduce((sum, value) => sum + Number(value || 0), 0);
      let start = 0;
      const segments = element.values.map((value, index) => {
        const end = start + Number(value || 0) / total * 100;
        const segment = colors[index % colors.length] + ' ' + start + '% ' + end + '%';
        start = end;
        return segment;
      });
      const pie = h('div', 'copilot-visualization-pie');
      pie.style.background = 'conic-gradient(' + segments.join(', ') + ')';
      pie.setAttribute('role', 'img');
      pie.setAttribute('aria-label', element.title || 'pie chart');
      const legend = h('div', 'copilot-visualization-pie-legend');
      element.labels.forEach((label, index) => {
        const item = h('div', 'copilot-visualization-pie-item');
        const swatch = h('span', 'copilot-visualization-pie-swatch');
        swatch.style.backgroundColor = colors[index % colors.length];
        item.append(swatch, h('span', null, String(label)), h('strong', null, String(element.values[index])));
        legend.append(item);
      });
      layout.append(pie, legend);
      content.append(h('h4', 'copilot-visualization-section', element.title || 'Pie chart'), decorateCopilotVisualizationElement(layout, element));
    } else if (element.type === 'quiz') {
      content.append(createCopilotQuizNode(card, element));
    } else if (element.type === 'form') {
      content.append(createCopilotInteractionFormNode(card, element));
    } else if (element.type === 'button') {
      const button = h('button', 'btn copilot-visualization-button', element.label || 'aksi');
      button.type = 'button';
      button.onclick = () => {
        if (element.action === 'toggle') {
          const target = [...card.querySelectorAll('[data-viz-key]')]
            .find(item => item.dataset.vizKey === element.target);
          if (!target) return;
          target.hidden = !target.hidden;
          button.setAttribute('aria-expanded', String(!target.hidden));
        } else if (element.action === 'send_to_ai') {
          submitCopilotMessage(element.message, { clearInput: false });
        }
      };
      content.append(decorateCopilotVisualizationElement(button, element));
    } else if (element.type === 'download') {
      const link = h('button', 'btn secondary copilot-visualization-download');
      link.type = 'button';
      link.append(ic('download'), h('span', null, element.label || 'unduh file'));
      if (element.fileName) link.title = element.fileName;
      link.onclick = async () => {
        link.disabled = true;
        try {
          const ticket = await copilotVisualizationAssetTicket(card, element);
          const anchor = document.createElement('a');
          anchor.href = ticket.url;
          if (element.fileName) anchor.download = element.fileName;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        } catch (error) {
          toast(error.message || 'file visualisasi gagal diunduh', 'err');
          link.disabled = false;
        }
      };
      content.append(decorateCopilotVisualizationElement(link, element));
    } else if (element.type === 'media') {
      const figure = h('figure', 'copilot-visualization-media');
      const height = Math.max(80, Math.min(700, Number(element.height) || 320)) + 'px';
      if (element.mode === 'wallpaper' && typeof element.mediaType === 'string' &&
          element.mediaType.startsWith('image/')) {
        const wallpaper = h('div', 'copilot-visualization-wallpaper fit-' +
          (element.fit === 'cover' ? 'cover' : 'contain'));
        wallpaper.style.height = height;
        wallpaper.setAttribute('role', 'img');
        wallpaper.setAttribute('aria-label', element.alt || element.caption || 'visualisasi wallpaper');
        if (element.overlayText) wallpaper.append(h('span', null, element.overlayText));
        figure.append(wallpaper);
        copilotVisualizationAssetTicket(card, element)
          .then(ticket => { wallpaper.style.backgroundImage = 'url("' + ticket.url + '")'; })
          .catch(error => {
            wallpaper.replaceChildren(h('span', 'copilot-visualization-pending',
              error.message || 'media visualisasi gagal dimuat.'));
          });
      } else {
        let media;
        if (typeof element.mediaType === 'string' && element.mediaType.startsWith('image/')) {
          media = h('img');
          media.alt = element.alt || '';
          media.loading = 'lazy';
        } else if (typeof element.mediaType === 'string' && element.mediaType.startsWith('video/')) {
          media = h('video');
          media.controls = true;
          media.preload = 'metadata';
          media.playsInline = true;
        } else {
          figure.append(h('div', 'copilot-visualization-pending', 'format media tidak didukung.'));
        }
        if (media) {
          media.className = 'copilot-visualization-media-content fit-' +
            (element.fit === 'cover' ? 'cover' : 'contain');
          media.style.height = height;
          media.style.maxHeight = height;
          media.addEventListener('error', () => toast('media visualisasi gagal dimuat', 'err'), { once: true });
          figure.append(media);
          copilotVisualizationAssetTicket(card, element)
            .then(ticket => { media.src = ticket.url; })
            .catch(error => {
              media.remove();
              figure.append(h('div', 'copilot-visualization-pending',
                error.message || 'media visualisasi gagal dimuat.'));
            });
        }
      }
      if (element.caption) figure.append(h('figcaption', null, element.caption));
      content.append(decorateCopilotVisualizationElement(figure, element));
    } else if (element.type === 'range') {
      const control = h('label', 'copilot-visualization-range');
      const row = h('span', 'copilot-visualization-row');
      row.append(h('span', null, element.label || ''));
      const output = h('output', null, String(element.value ?? 0) + (element.unit || ''));
      row.append(output);
      const input = h('input', 'copilot-visualization-range-input');
      input.type = 'range';
      input.min = String(element.min ?? 0);
      input.max = String(element.max ?? 100);
      input.step = String(element.step ?? 1);
      input.value = String(element.value ?? 0);
      input.setAttribute('aria-label', element.label || 'Kontrol visualisasi');
      input.addEventListener('input', () => {
        output.textContent = input.value + (element.unit || '');
        if (!element.target) return;
        const target = [...card.querySelectorAll('[data-viz-key]')]
          .find(item => item.dataset.vizKey === element.target);
        if (!target) return;
        if (target.classList.contains('copilot-visualization-metric')) {
          const value = $('.copilot-visualization-metric-value', target);
          if (value) value.textContent = input.value + (target.dataset.unit || '');
        } else if (target.classList.contains('copilot-visualization-progress')) {
          const value = $('.copilot-visualization-progress-value', target);
          const fill = $('.copilot-visualization-fill', target);
          const max = Number(target.dataset.max);
          if (value) value.textContent = input.value + (target.dataset.unit || '') + ' / ' + max + (target.dataset.unit || '');
          if (fill && max > 0) fill.style.width = Math.max(0, Math.min(100, Number(input.value) / max * 100)) + '%';
        }
      });
      control.append(row, input);
      content.append(decorateCopilotVisualizationElement(control, element));
    } else {
      content.append(h('div', 'copilot-visualization-pending',
        'Elemen visualisasi tidak dikenal oleh versi panel ini. Muat ulang halaman untuk memperbarui renderer.'));
    }
  });
  card.append(content);
  return card;
}
