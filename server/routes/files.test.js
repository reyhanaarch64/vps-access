'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');
const { pipeline } = require('node:stream/promises');
const test = require('node:test');
const express = require('express');
const Busboy = require('busboy');
const archiver = require('archiver');
const extract = require('extract-zip');
const { HttpError, describeErr, wrap } = require('../lib/errors');
const { createFilesystem } = require('../lib/filesystem');
const registerFileRoutes = require('./files');

async function createHarness(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vpsacc-upload-'));
  const block = path.join(root, 'blocked');
  const filesystem = createFilesystem({
    scope: root,
    block,
    fs,
    path,
    crypto,
    HttpError,
    describeErr
  });
  const app = express();
  app.use(express.json());
  registerFileRoutes(app, {
    wrap, HttpError, guard: filesystem.guard, SCOPE: root,
    publicShares: { files: {} }, dropPublicUnder() {},
    fs, fsp, path, Busboy, pipeline, archiver, extract,
    MEDIA_RE: /\.(png|jpe?g|gif|webp)$/i,
    rand: filesystem.rand, eachItem: filesystem.eachItem,
    asList: filesystem.asList, validName: filesystem.validName,
    describe: filesystem.describe, inBlock: filesystem.inBlock,
    lstatOrNull: filesystem.lstatOrNull, exists: filesystem.exists,
    freeName: filesystem.freeName, batchRes: filesystem.batchRes,
    describeErr, MAX_READ: 1024, tickets: new Map(),
    TICKET_MS: 1000, crypto, dirOf: filesystem.dirOf
  });
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status || 500).json({ error: error.message });
  });
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fsp.rm(root, { recursive: true, force: true });
  });
  return { root, base: 'http://127.0.0.1:' + server.address().port };
}

test('uploads large multipart files and reports existing-file conflicts', async t => {
  const { root, base } = await createHarness(t);
  const content = Buffer.alloc(3 * 1024 * 1024, 0x61);
  const form = new FormData();
  form.append('files', new Blob([content]), 'large.bin');
  const response = await fetch(base + '/api/upload?path=' + encodeURIComponent(root), {
    method: 'POST',
    body: form
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: ['large.bin'],
    failed: [],
    success: true
  });
  assert.deepEqual(await fsp.readFile(path.join(root, 'large.bin')), content);
  assert.deepEqual((await fsp.readdir(root)).filter(name => name.endsWith('.tmp')), []);

  const duplicate = new FormData();
  duplicate.append('files', new Blob(['replacement']), 'large.bin');
  const duplicateResponse = await fetch(base + '/api/upload?path=' + encodeURIComponent(root), {
    method: 'POST',
    body: duplicate
  });
  assert.equal(duplicateResponse.status, 200);
  const result = await duplicateResponse.json();
  assert.deepEqual(result.ok, []);
  assert.equal(result.failed[0].error, 'sudah ada');
  assert.equal((await fsp.stat(path.join(root, 'large.bin'))).size, content.length);
});

test('cleans temporary files when a multipart request is interrupted', async t => {
  const { root, base } = await createHarness(t);
  const boundary = 'vpsacc-interrupted-upload';
  const header = '--' + boundary +
    '\r\nContent-Disposition: form-data; name="files"; filename="partial.bin"' +
    '\r\nContent-Type: application/octet-stream\r\n\r\n';
  const body = Buffer.alloc(256 * 1024, 0x62);
  const request = http.request(base + '/api/upload?path=' + encodeURIComponent(root), {
    method: 'POST',
    headers: {
      'Content-Type': 'multipart/form-data; boundary=' + boundary,
      'Content-Length': Buffer.byteLength(header) + body.length + 1024 * 1024
    }
  });
  request.on('error', () => {});
  request.write(header);
  request.write(body);

  const deadline = Date.now() + 2000;
  let temporaryFiles = [];
  while (Date.now() < deadline) {
    temporaryFiles = (await fsp.readdir(root)).filter(name => name.startsWith('.vpsacc-'));
    if (temporaryFiles.length) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(temporaryFiles.length, 1, 'server should have started a temporary file write');
  request.destroy();

  while (Date.now() < deadline) {
    temporaryFiles = (await fsp.readdir(root)).filter(name => name.startsWith('.vpsacc-'));
    if (!temporaryFiles.length) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(temporaryFiles, []);
  await assert.rejects(fsp.stat(path.join(root, 'partial.bin')), { code: 'ENOENT' });
});
