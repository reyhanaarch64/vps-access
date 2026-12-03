'use strict';

function setView(view) {
  if (S.selecting) { S.selecting = false; S.sel.clear(); }
  S.view = view;
  if (view === 'copilot') showCopilotScreen('home');
  else closeCopilotTabDrawer();
  chrome();
  if (processPollTimer) { clearInterval(processPollTimer); processPollTimer = null; }
  if (CP.pollTimer) { clearInterval(CP.pollTimer); CP.pollTimer = null; }
  if (view === 'terminal') {
    if (!webTerminals.length) createWebTerminalSession();
    else {
      fitActiveWebTerminal();
      const cur = activeWebTerminal();
      if (cur && cur.term) try { cur.term.focus(); } catch (e) {}
    }
  } else if (view === 'packages') {
    loadPackages();
  } else if (view === 'processes') {
    refreshProcesses();
    processPollTimer = setInterval(() => { if (S.view === 'processes') refreshProcesses(); }, 2500);
  } else if (view === 'copilot') {
    loadCopilot();
    CP.pollTimer = setInterval(() => {
      if (CP.screen === 'chat') copilotPoll();
      else if (CP.screen === 'home') refreshCopilotHome();
    }, 350);
  }
}

const CP = {
  chats: [], active: LS.get('vpsacc_copilot_active', null), after: 0, replayUntil: 0, replayAssistantThroughSeq: 0, pollTimer: null, polling: false, loaded: false, chatLoadSeq: 0,
  chatSelectionMode: false, selectedChatIds: new Set(), chatPressTimer: null, chatPressStart: null, suppressChatClickId: null, chatClickSuppressTimer: null, bulkDeletingChats: false,
  assistantNode: null, assistantText: '', assistantSegment: null, activities: new Map(), workDrawer: null, workList: null, commandStates: new Map(),
  mcpApprovals: new Map(), assistantMessageIds: new Set(), visualizations: new Set(), webSearches: new Set(), busy: false, stoppingChatId: null, authenticated: false,
  mentionServers: [], mentionServersAt: 0, mentionServersPromise: null,
  mentionChoices: [], mentionChoiceIndex: 0, mentionToken: null,
  settings: null, screen: 'home', autoOpenLastChat: LS.get('vpsacc_copilot_auto_open_last', '0') === '1',
  hideTabMenu: LS.get('vpsacc_copilot_hide_tab_menu', '0') === '1', homePolling: false, homeRefreshAt: 0,
  loginJobId: null, loginAfter: 0, loginOutput: '', loginPollTimer: null, loginPolling: false, loginStarting: false,
  pendingFiles: [], uploadingFiles: false, fileObjectUrls: new Map()
};
let copilotDiagramSeq = 0;
