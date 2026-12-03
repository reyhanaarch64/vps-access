const COPILOT_FILE_ICONS = {
  images: 'image', videos: 'movie', text: 'code', documents: 'description', archives: 'folder_zip'
};
function copilotFileUrl(id) {
  return '/api/copilot/files/' + encodeURIComponent(id) + '/content';
}
function revokeCopilotFileUrls() {
  for (const url of CP.fileObjectUrls.values()) URL.revokeObjectURL(url);
  CP.fileObjectUrls.clear();
}
async function cacheCopilotImage(file, blob) {
  if (!window.CopilotFileCache || file.category !== 'images') return;
  try {
    await window.CopilotFileCache.put({
      id: file.id, name: file.originalName, type: file.mimeType, blob
    });
  } catch (error) {
    console.warn('[copilot] gagal menyimpan cache gambar lokal', error);
    toast('gambar tersimpan di server, tetapi cache browser gagal disimpan', 'err');
  }
}
async function copilotFileBlob(file) {
  if (file.available) {
    const response = await fetch(copilotFileUrl(file.id), {
      headers: { Authorization: 'Bearer ' + S.token }
    });
    if (response.ok) {
      const blob = await response.blob();
      if (file.category === 'images') await cacheCopilotImage(file, blob);
      return blob;
    }
    if (response.status !== 410 && response.status !== 404) {
      let data = null;
      try { data = await response.json(); } catch (error) {}
      throw new Error(data && data.error || 'file gagal dimuat');
    }
  }
  if (file.category === 'images' && window.CopilotFileCache) {
    const cached = await window.CopilotFileCache.get(file.id);
    if (cached && cached.blob instanceof Blob) return cached.blob;
  }
  throw new Error('file sudah tidak tersedia');
}
function copilotFileObjectUrl(file, blob) {
  let url = CP.fileObjectUrls.get(file.id);
  if (!url) {
    url = URL.createObjectURL(blob);
    CP.fileObjectUrls.set(file.id, url);
  }
  return url;
}
function openCopilotMedia(file) {
  const overlay = h('div', 'ov copilot-media-viewer');
  const backdrop = h('div', 'back');
  const panel = h('div', 'copilot-media-viewer-panel');
  const close = h('button', 'copilot-media-viewer-close');
  close.type = 'button';
  close.title = 'Tutup';
  close.setAttribute('aria-label', 'Tutup pemutar media');
  close.append(ic('close'));
  const content = h('div', 'copilot-media-viewer-content');
  const caption = h('div', 'copilot-media-viewer-caption', file.originalName || 'file media');
  panel.append(close, content, caption);
  overlay.append(backdrop, panel);
  backdrop.onclick = () => closeOv();
  close.onclick = () => closeOv();
  openOv(overlay);

  if (file.category === 'videos') {
    const player = h('video', 'copilot-media-viewer-video');
    player.controls = true;
    player.preload = 'metadata';
    player.playsInline = true;
    content.append(player);
    api('POST', '/copilot/files/' + encodeURIComponent(file.id) + '/stream-ticket', {})
      .then(result => { if (player.isConnected) player.src = result.url; })
      .catch(error => {
        if (player.isConnected) content.replaceChildren(h('div', 'copilot-media-viewer-error',
          error.message || 'video sudah tidak tersedia'));
      });
    return;
  }

  const image = h('img', 'copilot-media-viewer-image');
  image.alt = file.originalName || 'gambar yang dikirim';
  content.append(image);
  copilotFileBlob(file)
    .then(blob => { if (image.isConnected) image.src = copilotFileObjectUrl(file, blob); })
    .catch(error => {
      if (image.isConnected) content.replaceChildren(h('div', 'copilot-media-viewer-error',
        error.message || 'gambar sudah tidak tersedia'));
    });
}
function renderCopilotMessageFiles(row, files) {
  const visibleFiles = Array.isArray(files)
    ? files.filter(file => file && typeof file.id === 'string')
    : [];
  if (!visibleFiles.length) return;
  const mediaCount = visibleFiles.filter(file =>
    file.category === 'images' || file.category === 'videos'
  ).length;
  const soloMedia = visibleFiles.length === 1 && mediaCount === 1;
  const container = h('div', 'copilot-message-attachments' +
    (soloMedia ? ' single-media' : '') + (mediaCount > 1 ? ' media-grid' : ''));
  row.append(container);
  visibleFiles.forEach(file => {
    if (file.category === 'images' || file.category === 'videos') {
      if (file.category === 'videos' && !file.available) {
        const item = h('div', 'copilot-message-attachment copilot-message-media-missing');
        item.dataset.fileId = file.id;
        const name = h('span', 'copilot-message-attachment-name', file.originalName || 'file');
        item.append(ic(COPILOT_FILE_ICONS.videos), name, h('span', null, 'video sudah tidak tersedia'));
        if (file.source === 'mention') item.append(h('span', 'copilot-file-source-badge', 'disebut'));
        container.append(item);
        return;
      }
      const tile = h('button', 'copilot-message-media' + (soloMedia ? ' solo' : ''));
      tile.type = 'button';
      tile.title = 'Buka ' + (file.originalName || 'media');
      tile.setAttribute('aria-label', 'Buka ' + (file.category === 'videos' ? 'video ' : 'gambar ') +
        (file.originalName || 'lampiran'));
      if (file.category === 'videos') {
        const preview = h('video', 'copilot-message-media-preview video');
        preview.preload = 'metadata';
        preview.muted = true;
        preview.playsInline = true;
        preview.setAttribute('aria-hidden', 'true');
        preview.title = file.originalName || '';
        preview.dataset.fileId = file.id;
        tile.append(preview, h('span', 'ms copilot-message-media-play', 'play_arrow'));
        api('POST', '/copilot/files/' + encodeURIComponent(file.id) + '/stream-ticket', {})
          .then(result => { if (preview.isConnected) preview.src = result.url; })
          .catch(() => {
            if (!tile.isConnected) return;
            tile.disabled = true;
            tile.classList.add('missing');
            preview.remove();
            $('.copilot-message-media-play', tile)?.remove();
            tile.append(h('span', 'copilot-message-media-unavailable', 'video sudah tidak tersedia'));
          });
      } else {
        const preview = h('img', 'copilot-message-media-preview image');
        preview.alt = '';
        preview.loading = 'lazy';
        preview.dataset.fileId = file.id;
        tile.append(preview);
        copilotFileBlob(file).then(blob => {
          if (preview.isConnected) preview.src = copilotFileObjectUrl(file, blob);
        }).catch(() => {
          if (!tile.isConnected) return;
          tile.disabled = true;
          tile.classList.add('missing');
          preview.remove();
          tile.append(h('span', 'copilot-message-media-unavailable',
            'file tidak tersedia di perangkat ini'));
        });
      }
      tile.append(h('span', 'copilot-message-media-caption',
        (file.originalName || 'file media') + (file.source === 'mention' ? ' · disebut' : '')));
      tile.onclick = () => openCopilotMedia(file);
      container.append(tile);
      return;
    }
    const item = h('div', 'copilot-message-attachment');
    item.dataset.fileId = file.id;
    const name = h('span', 'copilot-message-attachment-name', file.originalName || 'file');
    item.append(ic(COPILOT_FILE_ICONS[file.category] || 'attach_file'), name);
    if (file.source === 'mention') item.append(h('span', 'copilot-file-source-badge', 'disebut'));
    const download = h('button', 'copilot-file-download', 'unduh');
    download.type = 'button';
    download.onclick = async () => {
      download.disabled = true;
      try {
        const blob = await copilotFileBlob(file);
        const url = URL.createObjectURL(blob);
        const link = h('a');
        link.href = url;
        link.download = file.originalName || 'file';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) {
        toast(error.message || 'file gagal diunduh', 'err');
      } finally { download.disabled = false; }
    };
    if (!file.available) {
      item.classList.add('copilot-message-attachment-missing');
      item.append(h('span', null, 'file sudah tidak tersedia'));
    } else item.append(download);
    container.append(item);
  });
}
function renderCopilotPendingFiles() {
  const container = $('#copilotPendingFiles');
  if (!container) return;
  container.replaceChildren();
  CP.pendingFiles.forEach(file => {
    const item = h('div', 'copilot-pending-file');
    item.append(ic(COPILOT_FILE_ICONS[file.category] || 'attach_file'));
    item.append(h('span', 'copilot-pending-file-name', file.originalName));
    if (file.source === 'mention') item.append(h('span', 'copilot-file-source-badge', 'disebut'));
    const remove = h('button', 'copilot-pending-file-remove');
    remove.type = 'button';
    remove.title = 'hapus lampiran dari pesan';
    remove.setAttribute('aria-label', 'hapus ' + file.originalName + ' dari pesan');
    remove.append(ic('close'));
    remove.onclick = () => {
      CP.pendingFiles = CP.pendingFiles.filter(pending => pending.id !== file.id);
      renderCopilotPendingFiles();
      updateCopilotControls();
    };
    item.append(remove);
    container.append(item);
  });
  container.classList.toggle('hidden', CP.pendingFiles.length === 0);
  container.classList.toggle('uploading', CP.uploadingFiles);
}
async function uploadCopilotFiles(event) {
  const input = event.currentTarget;
  const selected = [...input.files];
  input.value = '';
  if (!selected.length || !CP.active || CP.uploadingFiles || CP.busy) return;
  const chatId = CP.active;
  CP.uploadingFiles = true;
  renderCopilotPendingFiles();
  updateCopilotControls();
  let uploadedCount = 0;
  const errors = [];
  for (const selectedFile of selected) {
    const body = new FormData();
    body.append('file', selectedFile, selectedFile.name);
    try {
      const result = await api('POST', '/copilot/chats/' + encodeURIComponent(chatId) + '/files', body);
      const file = result.file;
      if (file.category === 'images') await cacheCopilotImage(file, selectedFile);
      if (CP.active === chatId) {
        CP.pendingFiles.push(file);
        renderCopilotPendingFiles();
      }
      uploadedCount++;
    } catch (error) {
      errors.push(selectedFile.name + ': ' + (error.message || 'upload gagal'));
    }
  }
  CP.uploadingFiles = false;
  renderCopilotPendingFiles();
  updateCopilotControls();
  if (uploadedCount && CP.active === chatId) await loadCopilotChat(chatId, { quiet: true });
  if (errors.length) toast(errors.join('\n'), 'err');
  else if (uploadedCount) toast(uploadedCount + ' file tersimpan');
}
