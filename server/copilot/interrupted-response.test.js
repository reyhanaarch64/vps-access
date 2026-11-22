'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const persistInterruptedResponse = require('./interrupted-response');

test('stores streamed partial text and marks it as interrupted', () => {
  const chat = {
    stopRequested: true,
    activeTurnId: 'turn-1',
    liveAssistant: 'partial answer',
    messages: [{ role: 'user', content: 'question' }]
  };
  const event = persistInterruptedResponse(chat, 1234);

  assert.deepEqual(chat.messages.at(-1), {
    role: 'assistant',
    content: 'partial answer',
    at: 1234,
    turnId: 'turn-1',
    interrupted: true
  });
  assert.deepEqual(chat.pendingUserStopContext, { at: 1234, turnId: 'turn-1' });
  assert.equal(chat.stopRequested, false);
  assert.deepEqual(event, { content: 'partial answer', at: 1234, turnId: 'turn-1', messageId: undefined });
});

test('marks the last saved assistant chunk when stop arrives during a tool call', () => {
  const previous = { role: 'assistant', content: 'tool preamble', turnId: 'turn-2' };
  const chat = {
    stopRequested: true,
    activeTurnId: 'turn-2',
    liveAssistant: '',
    messages: [previous]
  };
  const event = persistInterruptedResponse(chat, 5678);

  assert.equal(chat.messages.length, 1);
  assert.equal(previous.interrupted, true);
  assert.equal(event.content, '');
});

test('does not alter a turn without an explicit user stop request', () => {
  const chat = {
    stopRequested: false,
    activeTurnId: 'turn-3',
    liveAssistant: 'complete',
    messages: []
  };

  assert.equal(persistInterruptedResponse(chat, 9), null);
  assert.equal(chat.messages.length, 0);
});
