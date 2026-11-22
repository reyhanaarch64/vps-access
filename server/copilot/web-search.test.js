'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  createWebSearchService,
  extractPage,
  extractSearchResults,
  isPublicAddress,
  normalizePublicUrl,
  safeFetch
} = require('./web-search');

test('allows public web URLs and rejects private or non-web destinations', async () => {
  assert.equal(normalizePublicUrl('https://example.com/article#section').href, 'https://example.com/article');
  for (const address of [
    'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.1.1/',
    'http://[::1]/',
    'file:///etc/passwd',
    'https://user:pass@example.com/'
  ]) {
    assert.throws(() => normalizePublicUrl(address));
  }
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('10.0.0.1'), false);
  assert.equal(isPublicAddress('2001:4860:4860::8888'), true);
  assert.equal(isPublicAddress('fd00::1'), false);
  await assert.rejects(safeFetch('http://cdn.example/image.png', { httpsOnly: true }), /HTTPS/);
});

test('extracts public search links and readable page text', () => {
  const rss = extractSearchResults(`
    <rss><channel><item>
      <title>Example &amp; Guide</title>
      <link>https://example.com/article</link>
      <description>A useful snippet</description>
    </item><item>
      <title>Unsafe</title><link>http://127.0.0.1/private</link><description>no</description>
    </item></channel></rss>
  `);
  assert.deepEqual(rss, [{
    url: 'https://example.com/article',
    title: 'Example & Guide',
    snippet: 'A useful snippet'
  }]);
  const results = extractSearchResults(`
    <div class="result">
      <a class="result__a" href="https://example.com/article">Example &amp; Guide</a>
      <a class="result__snippet">A <b>useful</b> snippet</a>
    </div>
    <a class="result__a" href="http://127.0.0.1/private">unsafe result</a>
  `);
  assert.deepEqual(results, [{
    url: 'https://example.com/article',
    title: 'Example & Guide',
    snippet: 'A useful snippet'
  }]);
  const bingUrl = destination => {
    const encoded = Buffer.from(destination).toString('base64url');
    return 'https://www.bing.com/ck/a?u=a1' + encoded;
  };
  const bing = extractSearchResults(`
    <ol id="b_results">
      <li class="b_algo">
        <h2><a href="${bingUrl('https://nodejs.org/')}"><strong>Node.js</strong> runtime</a></h2>
        <div class="b_caption"><p>The official Node.js website.</p></div>
      </li>
      <li class="b_algo">
        <h2><a href="${bingUrl('https://example.com/guide')}">Node.js Guide</a></h2>
        <div class="b_caption"><p>Guide content.</p></div>
      </li>
    </ol>
  `);
  assert.deepEqual(bing, [
    { url: 'https://nodejs.org/', title: 'Node.js runtime', snippet: 'The official Node.js website.' },
    { url: 'https://example.com/guide', title: 'Node.js Guide', snippet: 'Guide content.' }
  ]);
  assert.deepEqual(extractPage('<title>Title &amp; More</title><script>ignore()</script><p>Hello&nbsp;web</p>'), {
    title: 'Title & More',
    description: '',
    text: 'Title & More Hello web'
  });
  assert.doesNotThrow(() => extractPage('&#9999999;'));
});

test('searches and fetches text pages without a browser and returns compact source metadata', async () => {
  const requests = [];
  const service = createWebSearchService({
    async fetchUrl(url) {
      requests.push(url);
      if (url.startsWith('https://www.bing.com/search?')) {
        const destination = Buffer.from('https://example.com/news').toString('base64url');
        return {
          status: 200,
          contentType: 'text/html',
          url,
          body: Buffer.from(`<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1${destination}">News</a></h2><div class="b_caption"><p>Search snippet</p></div></li>`)
        };
      }
      if (url === 'https://example.com/news') {
        return {
          status: 200,
          contentType: 'text/html',
          url,
          body: Buffer.from('<title>Example News</title><p>Fetched article content.</p>')
        };
      }
      throw new Error('favicon unavailable');
    }
  });
  const result = await service.search('latest public news');
  assert.equal(requests.length, 3);
  assert.match(requests[0], /latest\+public\+news/);
  assert.deepEqual(result.sources, [{
    url: 'https://example.com/news',
    host: 'example.com',
    title: 'Example News',
    favicon: ''
  }]);
  assert.equal(result.pages[0].text, 'Example News Fetched article content.');
});
