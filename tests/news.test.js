import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DOMParser } from 'linkedom';
import {
  CACHE_KEY, CACHE_TTL, COUNT_KEY, FRONT_URL, VISITED_PREFIX, createNewsLoader, isFresh, mountNews,
  normalizeCount, parseFront, previousUtcDay,
} from '../extension/src/news.js';

const html = readFileSync(new URL('./fixtures/front.html', import.meta.url), 'utf8');
const now = Date.parse('2026-11-04T12:00:00Z');
const parsed = parseFront(html, DOMParser);
const cache = { ...parsed, fetchedAt: now };

test('front parser preserves ranking and safely extracts titles and metadata', () => {
  assert.equal(parsed.day, '2026-11-03');
  assert.deepEqual(parsed.stories.map((s) => s.id), ['10', '11', '12', '13']);
  assert.deepEqual(parsed.stories[0], {
    id: '10', title: 'A & B <script>', url: 'https://example.com/a', points: 123,
    author: 'someone', comments: 42, commentsUrl: 'https://news.ycombinator.com/item?id=10',
  });
  assert.equal(parsed.stories[1].url, 'https://news.ycombinator.com/item?id=11');
  assert.equal(parsed.stories[1].comments, 0);
  assert.equal(parsed.stories[1].author, null);
  assert.equal(parsed.stories[2].url, parsed.stories[2].commentsUrl);
  assert.equal(parsed.stories[2].comments, 1);
  assert.equal(parsed.stories[3].url, parsed.stories[3].commentsUrl);
  assert.equal(parsed.stories[3].comments, 0);
});

test('unexpected HTML is an error rather than an empty successful cache', () => {
  assert.throws(() => parseFront('<html>Unavailable</html>', DOMParser));
  assert.throws(() => parseFront('<title>2026-11-03 front</title>', DOMParser));
});

test('story count accepts integers 1–30 and defaults to five', () => {
  for (const value of [undefined, null, '', 0, 31, -1, 1.5, 'bad']) assert.equal(normalizeCount(value), 5);
  for (const value of [1, 5, 30, '12']) assert.equal(normalizeCount(value), Number(value));
});

test('cache expires after 30 minutes or at UTC rollover, including month/year boundaries', () => {
  assert.equal(isFresh(cache, now), true);
  assert.equal(isFresh(cache, now + CACHE_TTL - 1), true);
  assert.equal(isFresh(cache, now + CACHE_TTL), false);
  assert.equal(isFresh(cache, now - 1), false);
  const { author, ...oldStory } = cache.stories[0];
  assert.equal(isFresh({ ...cache, stories: [oldStory] }, now), false);
  const midnight = Date.parse('2026-11-05T00:00:00Z');
  assert.equal(isFresh({ ...cache, fetchedAt: midnight - 1 }, midnight), false);
  assert.equal(previousUtcDay(Date.parse('2027-01-01T00:00:00Z')), '2026-12-31');
  assert.equal(previousUtcDay(Date.parse('2024-03-01T00:00:00Z')), '2024-02-29');
});

function loader(initial, fetcher) {
  const values = new Map(initial ? [[CACHE_KEY, initial]] : []);
  const store = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, value) };
  return { values, load: createNewsLoader({ store, fetcher, now: () => now, parse: (text) => parseFront(text, DOMParser) }) };
}

test('fresh cache avoids fetching; forced refresh updates it', async () => {
  let requests = 0;
  const { load } = loader(cache, async (url) => {
    assert.equal(url, FRONT_URL);
    requests++;
    return { ok: true, text: async () => html };
  });
  assert.equal((await load()).stale, false);
  assert.equal(requests, 0);
  await load({ force: true });
  assert.equal(requests, 1);
});

test('concurrent loads share a request and persist parsed stories', async () => {
  let requests = 0;
  const { load, values } = loader(null, async () => {
    requests++;
    return { ok: true, text: async () => html };
  });
  await Promise.all([load(), load()]);
  assert.equal(requests, 1);
  assert.deepEqual(values.get(CACHE_KEY), cache);
});

test('network, HTTP, parse and wrong-day failures retain dated stale cache', async () => {
  const old = { ...cache, fetchedAt: now - CACHE_TTL };
  for (const fetcher of [
    async () => { throw new Error('Offline'); },
    async () => ({ ok: false, status: 503 }),
    async () => ({ ok: true, text: async () => 'Bad gateway' }),
    async () => ({ ok: true, text: async () => html.replace('2026-11-03 front', '2026-11-02 front') }),
  ]) {
    const { load, values } = loader(old, fetcher);
    assert.deepEqual(await load(), { cache: old, stale: true });
    assert.deepEqual(values.get(CACHE_KEY), old);
    await assert.rejects(loader(null, fetcher).load());
  }
});

test('widget renders titles as text, persists count and follows changes from other tabs', async () => {
  // Use the same local backend as an ordinary preview, with a deterministic fresh cache.
  const values = new Map([[CACHE_KEY, JSON.stringify({ ...cache,
    day: previousUtcDay(), fetchedAt: Date.now() })]]);
  const previous = { document: globalThis.document, localStorage: globalThis.localStorage };
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const doc = new DOMParser().parseFromString('<html><body><section></section></body></html>', 'text/html');
  globalThis.document = doc;
  // storage captures localStorage on import; inject its public backend methods for this test.
  const { storage } = await import('../extension/src/storage.js');
  const original = { ...storage };
  let changed;
  Object.assign(storage, {
    get: async (key) => JSON.parse(values.get(key) ?? 'null'),
    set: async (key, value) => values.set(key, JSON.stringify(value)),
    getAll: async (prefix) => [...values].filter(([key]) => key.startsWith(prefix)).map(([, value]) => JSON.parse(value)),
    onChange: (listener) => { changed = listener; },
  });
  try {
    const root = doc.querySelector('section');
    await mountNews(root, { locale: 'en-US' });
    assert.equal(root.querySelector('.news-title').textContent, 'A & B <script>');
    assert.equal(root.querySelector('script'), null);
    assert.equal(root.querySelector('h2 a').href, FRONT_URL);
    assert.equal(root.querySelector('.news-source'), null);
    assert.equal(root.querySelector('.news-meta').tagName, 'SPAN');
    assert.equal(root.querySelector('.news-author').textContent, 'someone');
    assert.equal(root.querySelector('.news-author').href, 'https://news.ycombinator.com/user?id=someone');
    assert.match(root.querySelector('.news-list li').textContent, /123 points by someone · 42 comments/);
    assert.equal(root.querySelectorAll('.news-list li').length, 4);
    const input = root.querySelector('input');
    input.value = '1';
    input.dispatchEvent(new doc.defaultView.Event('change'));
    assert.equal(values.get(COUNT_KEY), '1');
    assert.equal(root.querySelectorAll('.news-list li').length, 1);
    changed(COUNT_KEY, 2);
    assert.equal(input.value, '2');
    assert.equal(root.querySelectorAll('.news-list li').length, 2);
    const title = root.querySelector('.news-title');
    const click = new doc.defaultView.Event('auxclick', { bubbles: true });
    Object.defineProperty(click, 'button', { value: 1 });
    title.dispatchEvent(click);
    await Promise.resolve();
    assert.equal(values.get(VISITED_PREFIX + title.href), JSON.stringify(title.href));
    assert.equal(title.classList.contains('is-visited'), true);
    assert.equal(root.querySelector('.news-meta a:last-child').classList.contains('is-visited'), false);
    changed(COUNT_KEY, 1);
    assert.equal(root.querySelector('.news-title').classList.contains('is-visited'), true);
    const comments = root.querySelector('.news-meta a:last-child');
    changed(VISITED_PREFIX + comments.href, comments.href);
    assert.equal(comments.classList.contains('is-visited'), true);
  } finally {
    Object.assign(storage, original);
    Object.assign(globalThis, previous);
  }
});
