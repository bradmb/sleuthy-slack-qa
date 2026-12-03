const apiOrigins = new Map([
  ['us', 'https://api.intercom.io'],
  ['eu', 'https://api.eu.intercom.io'],
  ['au', 'https://api.au.intercom.io'],
]);

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function plainArticleBody(article) {
  if (typeof article.body_markdown === 'string' && article.body_markdown.trim()) {
    return article.body_markdown.trim();
  }
  if (typeof article.body !== 'string') return '';
  return article.body
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[^]*?-->/g, '')
    .replace(/<\/?(?:p|div|br|li|h[1-6]|tr|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&([a-z]+|#[0-9]+|#x[\da-f]+);/gi, (entity, name) => {
      const key = name.toLowerCase();
      if (!key.startsWith('#')) return Object.hasOwn(entities, key) ? entities[key] : entity;
      const code = key.startsWith('#x') ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .replace(/\n\s*\n/g, '\n')
    .trim();
}

function helpCenterUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !/[<>|]/.test(url.href)) {
      return url;
    }
  } catch {
    return null;
  }
  return null;
}

async function readArticle({ origin, center, token }, id, fetcher) {
  const response = await fetcher(`${origin}/articles/${id}`, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Intercom-Version': '2.18' },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Intercom article request failed (HTTP ${response.status}).`);

  const article = await response.json();
  if (article?.type !== 'article' || String(article.id) !== id || article.state !== 'published' ||
      article.help_center_audience !== 'everyone' || !Array.isArray(article.parent_ids) || !article.parent_ids.length) return null;

  const url = helpCenterUrl(article.url);
  const prefix = center.pathname.endsWith('/') ? center.pathname : `${center.pathname}/`;
  const [collection, slug] = url?.pathname.split('/').slice(-2) ?? [];
  if (!url || url.origin !== center.origin || !url.pathname.startsWith(prefix) || collection !== 'articles' ||
      (slug !== id && !slug?.startsWith(`${id}-`))) return null;

  const title = typeof article.title === 'string' ? article.title.replace(/[<>|\r\n]/g, ' ').trim().slice(0, 120) : '';
  const text = plainArticleBody(article);
  return title && text ? { title, source: url.href, text } : null;
}

export async function readIntercomSources(env, fetcher = fetch) {
  const articleIds = [...new Set((env.INTERCOM_ARTICLE_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean))];
  if (!articleIds.length) return [];
  if (articleIds.length > 8 || articleIds.some(id => !/^\d{1,20}$/.test(id))) {
    throw new Error('Configure up to eight numeric Intercom article IDs.');
  }
  const origin = apiOrigins.get(env.INTERCOM_REGION || 'us');
  const center = helpCenterUrl(env.INTERCOM_HELP_CENTER_URL);
  const token = env.INTERCOM_ACCESS_TOKEN;
  if (!origin || !center || !token) throw new Error('Intercom needs a valid region, Help Center URL, and read-only token.');

  const results = await Promise.all(articleIds.map(id => readArticle({ origin, center, token }, id, fetcher)));
  return results.filter(Boolean);
}
