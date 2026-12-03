function updateCopilotControls() {
  const chat = CP.chats.find(x => x.id === CP.active);
  $('#copilotTitle').textContent = chat ? chat.title || 'Chat baru' : 'Pilih atau buat chat';
  const chatOpen = CP.screen === 'chat' && !!chat;
  const isRunning = !!chat?.running;
  const isStopping = !!chat?.stopping || CP.stoppingChatId === CP.active;
  const send = $('#copilotSend');
  $('#copilotDelete').disabled = !chatOpen || CP.busy || CP.uploadingFiles || !!chat?.running;
  $('#copilotInput').disabled = !chatOpen || !CP.authenticated || CP.busy || !!chat?.running;
  send.classList.toggle('stopping', isRunning);
  send.title = isRunning ? (isStopping ? 'Menghentikan respons…' : 'Hentikan respons') : 'Kirim';
  send.setAttribute('aria-label', send.title);
  $('.ms', send).textContent = isRunning ? 'stop_circle' : 'send';
  send.disabled = isRunning
    ? !chatOpen || !CP.authenticated || isStopping
    : $('#copilotInput').disabled || CP.uploadingFiles;
  $('#copilotPlus').disabled = !chatOpen || !CP.authenticated || CP.loading || CP.busy ||
    CP.uploadingFiles || !!chat?.running;
  $('#copilotNew').disabled = !CP.authenticated || CP.busy || CP.uploadingFiles || !!CP.loading;
  $('#copilotLogin').disabled = !!CP.loading || CP.loginStarting || !!CP.loginJobId;
  $('#copilotLogin').classList.toggle('hidden', CP.authenticated);
  const allowAll = CP.settings && CP.settings.approvalMode === 'allowAll';
  const scopeText = CP.scope ? 'Scope ' + CP.scope : '';
  $('#copilotScope').textContent = allowAll
    ? (scopeText ? scopeText + ' · semua tool' : 'semua tool aktif')
    : scopeText;
  $('#copilotScope').classList.toggle('full', CP.scope === '/' || allowAll);
  $('#copilotScope').title = allowAll
    ? 'Mode izinkan semua tool aktif: shell dan MCP jalan tanpa konfirmasi'
    : (CP.scope ? 'Scope filesystem: ' + CP.scope : '');
}
async function openCopilotSettings() {
  showCopilotScreen('settings');
  const content = $('#copilotSettingsContent');
  content.replaceChildren(h('div', 'copilot-settings-loading', 'Memuat pengaturan…'));
  try {
    const result = await api('GET', '/copilot/settings');
    const settings = result.settings;
    const form = h('div', 'copilot-settings-form');
    const navigationSection = h('section', 'copilot-settings-section');
    navigationSection.append(h('h2', 'copilot-settings-section-title', 'Tampilan dan navigasi'));
    const toggleField = (title, description, checked) => {
      const field = h('label', 'copilot-setting-toggle');
      const copy = h('span', 'copilot-setting-toggle-copy');
      copy.append(h('strong', null, title), h('small', null, description));
      const input = h('input', 'copilot-setting-toggle-input');
      input.type = 'checkbox';
      input.checked = checked;
      field.append(copy, input);
      return { field, input };
    };
    const autoOpen = toggleField(
      'Otomatis masuk obrolan terakhir',
      'Saat tab Copilot dibuka, langsung lanjutkan chat terakhir.',
      CP.autoOpenLastChat
    );
    const hideTabMenu = toggleField(
      'Sembunyikan tab menu di Copilot',
      'Sembunyikan navigasi utama selama di Copilot. Untuk pindah tab, kembali ke beranda dan buka menu hamburger.',
      CP.hideTabMenu
    );
    navigationSection.append(autoOpen.field, hideTabMenu.field);
    const privacySection = h('section', 'copilot-settings-section');
    privacySection.append(h('h2', 'copilot-settings-section-title', 'Privasi · Beta'));
    const timeContext = toggleField(
      'Time Context',
      'Kirim tanggal, jam, menit, dan jeda percakapan ke AI. Hanya berlaku untuk chat baru. Tidak mencakup lokasi atau nama kota.',
      !!settings.timeContext
    );
    privacySection.append(timeContext.field);
    const behaviorSection = h('section', 'copilot-settings-section');
    behaviorSection.append(h('h2', 'copilot-settings-section-title', 'Perilaku Copilot'));
    const hint = h('div', 'copilot-settings-hint',
      'Auto read-only MCP hanya berlaku untuk tools yang diizinkan dan ditandai read-only oleh runtime. Command preset aktif memakai executable dan argumen tetap di dalam scope; run_command bebas dan operasi MCP mutating/unknown tetap meminta izin. Preset checks menjalankan kode tes repo, jadi aktifkan hanya untuk repo tepercaya.');
    const activeCommandProfiles = new Set(
      Array.isArray(settings.autoCommandProfiles) ? settings.autoCommandProfiles : ['inspection']
    );
    const autoInspection = toggleField(
      'Preset inspection',
      'Izinkan perintah inspeksi tetap, termasuk git status dan git diff --stat, tanpa konfirmasi.',
      activeCommandProfiles.has('inspection')
    );
    const autoChecks = toggleField(
      'Preset checks',
      'Izinkan node --test di direktori kerja yang dipilih, tanpa konfirmasi.',
      activeCommandProfiles.has('checks')
    );
    const selectField = (label, current, options) => {
      const field = h('label', 'copilot-setting-field');
      field.append(h('span', 'copilot-setting-label', label));
      const select = h('select', 'copilot-setting-select');
      options.forEach(([value, name]) => {
        const option = h('option', null, name);
        option.value = value;
        select.append(option);
      });
      select.value = current;
      field.append(select);
      return { field, select };
    };
    const language = selectField('Bahasa jawaban', settings.language, [
      ['auto', 'Ikuti bahasa chat'],
      ['id', 'Bahasa Indonesia'],
      ['en', 'English']
    ]);
    const verbosity = selectField('Panjang jawaban', settings.verbosity, [
      ['concise', 'Ringkas'],
      ['balanced', 'Seimbang'],
      ['detailed', 'Rinci']
    ]);
    const approvalMode = selectField('Mode persetujuan tool', settings.approvalMode || 'manual', [
      ['manual', 'Manual · selalu minta izin'],
      ['readOnly', 'Otomatis baca saja · tool yang diizinkan'],
      ['allowAll', 'Izinkan semua tool · tanpa konfirmasi (berisiko)']
    ]);
    const customLabel = h('label', 'copilot-setting-field');
    customLabel.append(h('span', 'copilot-setting-label', 'Prompt tambahan (system prompt)'));
    const instructions = h('textarea', 'copilot-setting-instructions');
    instructions.rows = 8;
    instructions.maxLength = 12000;
    instructions.placeholder = 'Contoh: utamakan langkah praktis, gunakan Bahasa Indonesia, dan jelaskan perubahan file secara singkat.';
    instructions.value = settings.instructions || '';
    customLabel.append(instructions);
    const save = h('button', 'btn copilot-settings-save', 'Simpan pengaturan');
    save.type = 'button';
    behaviorSection.append(
      hint, language.field, verbosity.field, approvalMode.field,
      autoInspection.field, autoChecks.field, customLabel
    );
    form.append(navigationSection, privacySection, behaviorSection, save);
    content.replaceChildren(form);
    save.onclick = async () => {
      save.disabled = true;
      try {
        const nextMode = approvalMode.select.value;
        if (nextMode === 'allowAll' && (settings.approvalMode || 'manual') !== 'allowAll') {
          const ok = await confirmD(
            'Aktifkan izinkan semua tool?',
            'Mode ini mengizinkan Copilot menjalankan perintah shell, menulis/menghapus file, dan memanggil semua tool MCP tanpa meminta izin lagi. Risiko tinggi. Hanya aktifkan jika kamu memahami risikonya.',
            'Ya, aktifkan',
            true
          );
          if (!ok) {
            approvalMode.select.value = settings.approvalMode || 'manual';
            save.disabled = false;
            return;
          }
        }
        const updated = await api('PUT', '/copilot/settings', {
          language: language.select.value,
          verbosity: verbosity.select.value,
          instructions: instructions.value,
          approvalMode: nextMode,
          timeContext: timeContext.input.checked,
          autoCommandProfiles: [
            ...(autoInspection.input.checked ? ['inspection'] : []),
            ...(autoChecks.input.checked ? ['checks'] : [])
          ]
        });
        CP.settings = updated.settings;
        CP.autoOpenLastChat = autoOpen.input.checked;
        CP.hideTabMenu = hideTabMenu.input.checked;
        LS.set('vpsacc_copilot_auto_open_last', CP.autoOpenLastChat ? '1' : '0');
        LS.set('vpsacc_copilot_hide_tab_menu', CP.hideTabMenu ? '1' : '0');
        chrome();
        updateCopilotControls();
        showCopilotScreen('settings');
        toast('Pengaturan Copilot disimpan');
      } catch (e) {
        toast(e.message || 'Pengaturan Copilot gagal disimpan', 'err');
      } finally {
        save.disabled = false;
      }
    };
  } catch (e) {
    content.replaceChildren(h('div', 'copilot-settings-error',
      e.message || 'Pengaturan Copilot gagal dibuka. Coba muat ulang halaman.'));
    toast(e.message || 'Pengaturan Copilot gagal dibuka', 'err');
  }
}
