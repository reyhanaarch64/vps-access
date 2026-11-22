'use strict';

const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const SEARCH_ENDPOINT = 'https://www.bing.com/search';
const SEARCH_HOST = new URL(SEARCH_ENDPOINT).hostname;
const MAX_REDIRECTS = 4;
const REQUEST_TIMEOUT_MS = 10000;
const MAX_SEARCH_BYTES = 1024 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_FAVICON_BYTES = 12 * 1024;

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const octets = address.split('.').map(Number);
    const [a, b] = octets;
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0) ||
      (a === 255 && b === 255)
    );
  }
  if (family !== 6 || address.includes('%')) return false;
  const first = Number.parseInt(address.split(':')[0], 16);
  if (!Number.isInteger(first) || first < 0x2001 || first > 0x3fff) return false;
  if (first === 0x2001 && /^2001:(?:0|db8|0[1-9a-f]|01[0-9a-f])(?::|$)/i.test(address)) return false;
  if (first === 0x2002 || first === 0x3fff) return false;
  return true;
}

function normalizePublicUrl(input) {
  let url;
  try { url = new URL(input); }
  catch { throw new Error('URL sumber web tidak valid'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      (url.port && url.port !== '80' && url.port !== '443') ||
      (url.protocol === 'https:' && url.port === '80') ||
      (url.protocol === 'http:' && url.port === '443')) {
    throw new Error('hanya URL web publik HTTP/HTTPS standar yang didukung');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('host lokal tidak dapat diakses melalui pencarian web');
  }
  if (net.isIP(host) && !isPublicAddress(host)) {
    throw new Error('alamat IP privat tidak dapat diakses melalui pencarian web');
  }
  url.hash = '';
  return url;
}

async function resolvePublicAddresses(hostname) {
  if (net.isIP(hostname)) return [{ address: hostname, family: net.isIP(hostname) }];
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records.length || records.some(record => !isPublicAddress(record.address))) {
    throw new Error('host web tidak mengarah hanya ke alamat IP publik');
  }
  return records;
}

function requestOnce(url, addresses, maxBytes) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      error ? reject(error) : resolve(value);
    };
    const options = {
      protocol: url.protocol,
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || undefined,
      path: url.pathname + url.search,
      method: 'GET',
      headers: {
        'user-agent': 'VPSAccess/1.0 (+safe public fetch)',
        accept: 'text/html, text/plain, application/xhtml+xml, image/png, image/jpeg, image/gif, image/webp, image/avif, image/x-icon, image/vnd.microsoft.icon, video/mp4, video/webm, video/ogg, video/quicktime',
        'accept-encoding': 'identity'
      },
      lookup(hostname, lookupOptions, callback) {
        const selected = addresses[0];
        if (lookupOptions && lookupOptions.all) {
          callback(null, addresses);
        } else {
          callback(null, selected.address, selected.family);
        }
      }
    };
    const request = transport.request(options, response => {
      const status = response.statusCode || 0;
      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        response.resume();
        finish(null, { status, location, headers: response.headers, body: Buffer.alloc(0) });
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          request.destroy(new Error('respons web melewati batas ukuran'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => finish(null, {
        status,
        headers: response.headers,
        body: Buffer.concat(chunks)
      }));
      response.on('error', error => finish(error));
    });
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error('request web timeout')));
    request.on('error', error => finish(error));
    request.end();
  });
}

async function safeFetch(input, options = {}) {
  const maxBytes = options.maxBytes || MAX_PAGE_BYTES;
  let currentUrl = normalizePublicUrl(input);
  if (options.httpsOnly && currentUrl.protocol !== 'https:') {
    throw new Error('media remote hanya mendukung URL HTTPS');
  }
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    const addresses = await resolvePublicAddresses(currentUrl.hostname.replace(/^\[|\]$/g, ''));
    const response = await requestOnce(currentUrl, addresses, maxBytes);
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return {
        url: currentUrl.href,
        status: response.status,
        contentType: String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase(),
        body: response.body
      };
    }
    if (!response.location || redirect === MAX_REDIRECTS) {
      throw new Error('terlalu banyak redirect saat mengambil halaman web');
    }
    currentUrl = normalizePublicUrl(new URL(response.location, currentUrl).href);
    if (options.httpsOnly && currentUrl.protocol !== 'https:') {
      throw new Error('redirect media remote harus tetap memakai HTTPS');
    }
  }
  throw new Error('redirect halaman web tidak valid');
}

function decodeHtml(value) {
  return value
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, hex) => {
      const codePoint = Number.parseInt(hex, 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : ' ';
    })
    .replace(/&#(\d{1,7});?/g, (_, decimal) => {
      const codePoint = Number.parseInt(decimal, 10);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : ' ';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function stripHtml(value, maxLength) {
  return decodeHtml(value
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|svg|noscript|nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim())
    .slice(0, maxLength);
}

function findAttribute(tag, name) {
  const match = tag.match(new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", 'i'));
  return match ? decodeHtml(match[1] || match[2] || match[3] || '') : '';
}

function extractSearchResults(html, limit = 5) {
  const results = [];
  const bingItems = html.match(/<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>[\s\S]*?<\/li\s*>/gi) || [];
  for (const item of bingItems) {
    const heading = item.match(/<h2\b[^>]*>([\s\S]*?)<\/h2\s*>/i);
    if (!heading) continue;
    const anchor = heading[1].match(/<a\b[^>]*>/i);
    if (!anchor) continue;
    const href = findAttribute(anchor[0], 'href');
    let target;
    try {
      const candidate = new URL(decodeHtml(href));
      const encodedTarget = candidate.searchParams.get('u');
      const decodedTarget = candidate.hostname.toLowerCase() === SEARCH_HOST &&
        candidate.pathname.startsWith('/ck/a') && encodedTarget && encodedTarget.startsWith('a1')
        ? Buffer.from(encodedTarget.slice(2), 'base64url').toString('utf8')
        : candidate.href;
      target = normalizePublicUrl(decodedTarget);
    } catch {
      continue;
    }
    if (target.hostname.toLowerCase() === SEARCH_HOST.toLowerCase()) continue;
    if (results.some(result => result.url === target.href)) continue;
    const caption = item.match(/<div\b[^>]*class=["'][^"']*\bb_caption\b[^"']*["'][^>]*>([\s\S]*?)<\/div\s*>/i);
    const snippetMatch = caption && caption[1].match(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/i);
    results.push({
      url: target.href,
      title: stripHtml(heading[1].replace(/<a\b[^>]*>|<\/a\s*>/gi, ''), 240),
      snippet: snippetMatch ? stripHtml(snippetMatch[1], 500) : ''
    });
    if (results.length >= limit) break;
  }
  if (results.length) return results;
  if (/<rss\b/i.test(html)) {
    const items = html.match(/<item\b[^>]*>[\s\S]*?<\/item\s*>/gi) || [];
    for (const item of items) {
      const readTag = name => {
        const match = item.match(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)<\\/' + name + '\\s*>', 'i'));
        return match ? decodeHtml(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim()) : '';
      };
      const urlText = readTag('link');
      const title = stripHtml(readTag('title'), 240);
      if (!urlText || !title) continue;
      let target;
      try { target = normalizePublicUrl(urlText); }
      catch { continue; }
      if (target.hostname.toLowerCase() === SEARCH_HOST.toLowerCase()) continue;
      if (results.some(result => result.url === target.href)) continue;
      results.push({
        url: target.href,
        title,
        snippet: stripHtml(readTag('description'), 500)
      });
      if (results.length >= limit) break;
    }
    return results;
  }
  const anchors = html.match(/<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>[\s\S]*?<\/a\s*>/gi) || [];
  for (const anchor of anchors) {
    const tagEnd = anchor.indexOf('>');
    const href = findAttribute(anchor.slice(0, tagEnd + 1), 'href');
    const title = stripHtml(anchor.slice(tagEnd + 1).replace(/<\/a\s*>$/i, ''), 240);
    if (!href || !title) continue;
    let target;
    try {
      const candidate = new URL(decodeHtml(href), SEARCH_ENDPOINT);
      const redirected = candidate.searchParams.get('uddg');
      target = normalizePublicUrl(redirected || candidate.href);
    } catch {
      continue;
    }
    if (target.hostname === SEARCH_HOST) continue;
    const duplicate = results.some(result => result.url === target.href);
    if (duplicate) continue;
    const index = html.indexOf(anchor) + anchor.length;
    const rest = html.slice(index, index + 3000);
    const snippetMatch = rest.match(/<(?:a|div|td)\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|td)\s*>/i);
    results.push({
      url: target.href,
      title,
      snippet: snippetMatch ? stripHtml(snippetMatch[1], 500) : ''
    });
    if (results.length >= limit) break;
  }
  return results;
}

function extractPage(html, maxLength = 3500) {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const descriptionMatch = html.match(/<meta\b(?=[^>]*(?:name|property)=["'](?:description|og:description)["'])[^>]*>/i);
  const description = descriptionMatch ? findAttribute(descriptionMatch[0], 'content') : '';
  const title = titleMatch ? stripHtml(titleMatch[1], 240) : '';
  const text = stripHtml(html, maxLength);
  return {
    title,
    description: decodeHtml(description).slice(0, 500),
    text: text.slice(0, maxLength)
  };
}

async function fetchPage(url, fetchUrl) {
  const response = await fetchUrl(url, { maxBytes: MAX_PAGE_BYTES });
  if (response.status < 200 || response.status >= 300 ||
      !['text/html', 'application/xhtml+xml', 'text/plain'].includes(response.contentType)) {
    throw new Error('halaman bukan konten teks yang didukung');
  }
  const page = extractPage(response.body.toString('utf8'));
  const faviconUrl = new URL('/favicon.ico', response.url);
  let favicon = '';
  try {
    const icon = await fetchUrl(faviconUrl.href, { maxBytes: MAX_FAVICON_BYTES });
    if (icon.status >= 200 && icon.status < 300 &&
        ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon'].includes(icon.contentType)) {
      favicon = 'data:' + icon.contentType + ';base64,' + icon.body.toString('base64');
    }
  } catch {}
  return {
    url: response.url,
    host: new URL(response.url).hostname,
    title: page.title || new URL(response.url).hostname,
    description: page.description,
    text: page.text,
    favicon
  };
}

function createWebSearchService({ fetchUrl = safeFetch } = {}) {
  return {
    async search(query) {
      if (typeof query !== 'string' || !query.trim() || query.length > 300) {
        throw new Error('query pencarian web tidak valid');
      }
      const searchUrl = new URL(SEARCH_ENDPOINT);
      searchUrl.searchParams.set('q', query.trim());
      const response = await fetchUrl(searchUrl.href, { maxBytes: MAX_SEARCH_BYTES });
      if (response.status < 200 || response.status >= 300 ||
          !['text/html', 'application/rss+xml', 'application/xml', 'text/xml'].includes(response.contentType)) {
        throw new Error('mesin pencarian web tidak memberi hasil yang valid');
      }
      const results = extractSearchResults(response.body.toString('utf8'), 5);
      const fetched = await Promise.all(results.slice(0, 3).map(async result => {
        try {
          const page = await fetchPage(result.url, fetchUrl);
          return { ...page, fallbackSnippet: result.snippet };
        } catch {
          return null;
        }
      }));
      const pages = fetched.filter(Boolean);
      return {
        query: query.trim(),
        sources: pages.map(({ url, host, title, favicon }) => ({ url, host, title, favicon })),
        pages: pages.map(page => ({
          url: page.url,
          title: page.title,
          description: page.description,
          text: page.text || page.fallbackSnippet
        }))
      };
    }
  };
}

module.exports = {
  createWebSearchService,
  extractPage,
  extractSearchResults,
  isPublicAddress,
  normalizePublicUrl,
  safeFetch
};
