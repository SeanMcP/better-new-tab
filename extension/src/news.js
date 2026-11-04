import { storage } from './storage.js';

export const FRONT_URL = 'https://news.ycombinator.com/front';
export const COUNT_KEY = 'newsCount';
export const CACHE_KEY = 'newsCache';
export const VISITED_PREFIX = 'newsVisited:';
export const CACHE_TTL = 30 * 60 * 1000;

export function normalizeCount(value) {
  const count = Number(value);
  return Number.isInteger(count) && count >= 1 && count <= 30 ? count : 5;
}

export function previousUtcDay(now = Date.now()) {
  return new Date(now - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function safeUrl(href) {
  if (!href) return null;
  try {
    const url = new URL(href, FRONT_URL);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

// Parse in a detached document; never insert fetched markup into the live page.
export function parseFront(html, Parser = globalThis.DOMParser) {
  const doc = new Parser().parseFromString(html, 'text/html');
  const day = doc.querySelector('title')?.textContent.match(/^(\d{4}-\d{2}-\d{2}) front/)?.[1];
  if (!day) throw new Error('Missing Hacker News source date');
  const stories = [];
  for (const row of doc.querySelectorAll('tr.athing')) {
    const title = row.querySelector('.titleline > a');
    const id = row.getAttribute('id');
    if (!title?.textContent.trim() || !/^\d+$/.test(id)) continue;
    const metadata = row.nextElementSibling?.querySelector('.subtext');
    if (!metadata) continue;
    const commentsUrl = `https://news.ycombinator.com/item?id=${id}`;
    const commentLink = [...metadata.querySelectorAll('a')].find((a) =>
      /^(\d+\s+comments?|discuss)$/.test(a.textContent.trim()),
    );
    stories.push({
      id,
      title: title.textContent.trim(),
      url: safeUrl(title.getAttribute('href')) ?? commentsUrl,
      points: Number.parseInt(metadata.querySelector('.score')?.textContent, 10) || 0,
      author: metadata.querySelector('.hnuser')?.textContent.trim() || null,
      comments: Number.parseInt(commentLink?.textContent, 10) || 0,
      commentsUrl,
    });
  }
  if (!stories.length) throw new Error('No Hacker News stories found');
  return { day, stories: stories.slice(0, 30) };
}

export function isFresh(cache, now = Date.now()) {
  return Boolean(cache?.stories?.length && cache.stories.every((story) => Object.hasOwn(story, 'author'))
    && cache.day === previousUtcDay(now)
    && now >= cache.fetchedAt && now - cache.fetchedAt < CACHE_TTL);
}

// Injectable dependencies keep cache and failure behavior testable without a browser.
export function createNewsLoader({ store = storage, fetcher = globalThis.fetch,
  parse = parseFront, now = Date.now } = {}) {
  let inflight;
  return function load({ force = false } = {}) {
    if (inflight) return inflight;
    inflight = (async () => {
      const cache = await store.get(CACHE_KEY);
      if (!force && isFresh(cache, now())) return { cache, stale: false };
      try {
        const fetchedAt = now();
        const response = await fetcher(FRONT_URL, {
          credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = { ...parse(await response.text()), fetchedAt };
        // Do not replace yesterday's list with an unexpected page or an old server response.
        if (result.day !== previousUtcDay(fetchedAt)) throw new Error('Unexpected source date');
        await store.set(CACHE_KEY, result);
        return { cache: result, stale: !isFresh(result, now()) };
      } catch (error) {
        if (cache?.stories?.length) return { cache, stale: true };
        throw error;
      }
    })().finally(() => { inflight = null; });
    return inflight;
  };
}

export async function mountNews(root, { locale = navigator.language } = {}) {
  let count = normalizeCount(await storage.get(COUNT_KEY));
  // Chrome's native :visited styling is not reliable on extension new-tab pages.
  // One key per URL avoids losing clicks when multiple tabs save at once.
  const visited = new Set(await storage.getAll(VISITED_PREFIX));
  let current;
  const format = new Intl.NumberFormat(locale);
  root.innerHTML = `
    <header class="card-header">
      <h2><a href="${FRONT_URL}">News</a></h2>
      <label class="news-count">Stories <input type="number" min="1" max="30" step="1" aria-label="Number of news stories"></label>
    </header>
    <div class="news-body">
      <p class="news-status" role="status"></p>
      <button type="button" class="pill-button news-retry" hidden>Try again</button>
      <ol class="news-list"></ol>
    </div>`;
  const input = root.querySelector('input');
  const headingLink = root.querySelector('h2 a');
  const status = root.querySelector('.news-status');
  const retry = root.querySelector('.news-retry');
  const list = root.querySelector('.news-list');
  input.value = count;

  function link(text, href, className = '') {
    const a = document.createElement('a');
    a.textContent = text;
    a.href = safeUrl(href) ?? FRONT_URL;
    a.className = className;
    a.classList.toggle('is-visited', visited.has(a.href));
    return a;
  }

  function render() {
    list.replaceChildren();
    if (!current) return;
    headingLink.title = `Hacker News · ${current.day} (UTC)`;
    for (const story of current.stories.slice(0, count)) {
      const item = document.createElement('li');
      const meta = document.createElement('span');
      meta.className = 'news-meta';
      meta.append(` · ${format.format(story.points)} ${story.points === 1 ? 'point' : 'points'}`);
      if (story.author) {
        meta.append(' by ', link(story.author,
          `https://news.ycombinator.com/user?id=${encodeURIComponent(story.author)}`, 'news-author'));
      }
      meta.append(' · ',
        link(`${format.format(story.comments)} ${story.comments === 1 ? 'comment' : 'comments'}`, story.commentsUrl));
      item.append(link(story.title, story.url, 'news-title'), meta);
      list.append(item);
    }
  }

  const load = createNewsLoader();
  async function refresh(options) {
    if (!current) status.textContent = 'Loading stories…';
    retry.hidden = true;
    try {
      const result = await load(options);
      current = result.cache;
      render();
      status.textContent = result.stale ? `Showing cached stories from ${current.day} (UTC). Refresh unavailable.` : '';
      retry.hidden = !result.stale;
    } catch {
      status.textContent = 'Unable to load stories.';
      retry.hidden = false;
    }
  }

  input.addEventListener('change', () => {
    count = normalizeCount(input.value);
    input.value = count;
    storage.set(COUNT_KEY, count);
    render();
  });
  storage.onChange((key, value) => {
    if (key.startsWith(VISITED_PREFIX)) {
      const url = key.slice(VISITED_PREFIX.length);
      if (value) visited.add(url);
      else visited.delete(url);
      for (const a of root.querySelectorAll('a')) {
        if (a.href === url) a.classList.toggle('is-visited', visited.has(url));
      }
      return;
    }
    if (key !== COUNT_KEY) return;
    count = normalizeCount(value);
    input.value = count;
    render();
  });
  async function markVisited(event) {
    if (event.type === 'auxclick' && event.button !== 1) return;
    const a = event.target.closest('a');
    if (!a || !root.contains(a)) return;
    const url = a.href;
    visited.add(url);
    for (const other of root.querySelectorAll('a')) {
      if (other.href === url) other.classList.add('is-visited');
    }
    // Finish persisting before a normal click unloads the new-tab document.
    const navigate = event.type === 'click' && event.button === 0
      && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
    if (navigate) event.preventDefault();
    try {
      await storage.set(VISITED_PREFIX + url, url);
    } catch (error) {
      console.error('Unable to save viewed news link', error);
    } finally {
      if (navigate) globalThis.location.assign(url);
    }
  }
  root.addEventListener('click', markVisited);
  root.addEventListener('auxclick', markVisited);
  retry.addEventListener('click', () => refresh({ force: true }));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  await refresh();
}
