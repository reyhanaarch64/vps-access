function showCopilotScreen(screen) {
  CP.screen = screen;
  $('#copilotHome').classList.toggle('hidden', screen !== 'home');
  $('#copilotSettingsScreen').classList.toggle('hidden', screen !== 'settings');
  $('#copilotChatScreen').classList.toggle('hidden', screen !== 'chat');
  $('#copilotTabMenuButton').classList.toggle('hidden', screen !== 'home' || !CP.hideTabMenu);
  closeCopilotTabDrawer();
}
function closeCopilotTabDrawer() {
  const drawer = $('#copilotTabDrawer');
  const backdrop = $('#copilotTabBackdrop');
  const button = $('#copilotTabMenuButton');
  if (!drawer || !backdrop || !button) return;
  drawer.classList.add('hidden');
  backdrop.classList.add('hidden');
  drawer.setAttribute('aria-hidden', 'true');
  button.setAttribute('aria-expanded', 'false');
}
function toggleCopilotTabDrawer() {
  if (CP.screen !== 'home' || !CP.hideTabMenu) return;
  const drawer = $('#copilotTabDrawer');
  const backdrop = $('#copilotTabBackdrop');
  const button = $('#copilotTabMenuButton');
  const open = drawer.classList.contains('hidden');
  drawer.classList.toggle('hidden', !open);
  backdrop.classList.toggle('hidden', !open);
  drawer.setAttribute('aria-hidden', String(!open));
  button.setAttribute('aria-expanded', String(open));
}
function navigateFromCopilotHome(view) {
  closeCopilotTabDrawer();
  if (view === 'files') {
    setView('files');
    if (S.path !== S.home) go(S.home);
  } else setView(view);
}
async function refreshCopilotHome() {
  if (CP.homePolling || Date.now() - CP.homeRefreshAt < 2500 || S.view !== 'copilot' || CP.screen !== 'home') return;
  CP.homePolling = true;
  CP.homeRefreshAt = Date.now();
  try {
    const data = await api('GET', '/copilot/chats');
    if (S.view !== 'copilot' || CP.screen !== 'home') return;
    CP.chats = data.chats || [];
    if (CP.active && !CP.chats.some(chat => chat.id === CP.active)) setActiveCopilotChat(null);
    renderCopilotChats();
  } catch (error) {
    console.warn('[copilot] gagal memperbarui daftar chat', error);
  } finally {
    CP.homePolling = false;
  }
}
