'use strict';

const fs = require('fs');

function loadConfig(rootDir, argv = process.argv) {
  const flag = (argv.find(arg => arg.startsWith('--scope=')) || '--scope=root').split('=')[1];
  return Object.freeze({
    port: 9900,
    host: '0.0.0.0',
    block: fs.realpathSync(rootDir),
    scope: flag === 'full' ? '/' : fs.realpathSync('/root'),
    maxRead: 5 * 1024 * 1024,
    maxFail: 5,
    banMs: 15 * 60 * 1000,
    ticketMs: 5 * 60 * 1000,
    wsTicketMs: 120 * 1000,
    maxTerminals: 8,
    mediaRe: /\.(png|jpe?g|gif|webp|bmp|ico|svg|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|flac|aac)$/i
  });
}

module.exports = { loadConfig };
