'use strict';

function persistInterruptedResponse(chat, at = Date.now()) {
  if (!chat.stopRequested) return null;
  const turnId = chat.activeTurnId;
  const content = typeof chat.liveAssistant === 'string' ? chat.liveAssistant : '';
  let message = typeof turnId === 'string'
    ? [...chat.messages].reverse().find(item => item.role === 'assistant' && item.turnId === turnId)
    : null;
  if (content) {
    if (message && message.content === content) {
      message.interrupted = true;
    } else {
      message = {
        role: 'assistant', content, at,
        ...(typeof turnId === 'string' ? { turnId } : {}),
        interrupted: true
      };
      chat.messages.push(message);
      chat.messages = chat.messages.slice(-500);
    }
  } else if (message) {
    message.interrupted = true;
  }
  chat.pendingUserStopContext = { at, turnId };
  chat.stopRequested = false;
  return { content, at, turnId, messageId: message && message.messageId };
}

module.exports = persistInterruptedResponse;
