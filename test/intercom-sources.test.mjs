import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readIntercomSources } from '../src/intercom-sources.mjs';

const env = {
  INTERCOM_ARTICLE_IDS: '12, 12',
  INTERCOM_HELP_CENTER_URL: 'https://help.example.com/my-center',
  INTERCOM_REGION: 'eu',
  INTERCOM_ACCESS_TOKEN: 'mock-read-only-token',
};
const published = {
  type: 'article', id: '12', state: 'published', parent_ids: [9], help_center_audience: 'everyone',
  url: 'https://help.example.com/my-center/en/articles/12-weekly-reports',
  title: 'Weekly Reports', body_markdown: 'Open **Reports**.',
};

test('empty configuration makes no API request', async () => {
  assert.deepEqual(await readIntercomSources({}, () => assert.fail('Unexpected API request')), []);
});

test('reads the configured published article fresh and returns its citation', async () => {
  let count = 0;
  const fetcher = async (url, options) => {
    count++;
    assert.equal(url, 'https://api.eu.intercom.io/articles/12');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, `Bearer ${env.INTERCOM_ACCESS_TOKEN}`);
    return Response.json({ ...published, body_markdown: `Published revision ${count}` });
  };
  for (const revision of [1, 2]) {
    assert.deepEqual(await readIntercomSources(env, fetcher), [{
      title: published.title, source: published.url, text: `Published revision ${revision}`,
    }]);
  }
  assert.equal(count, 2);
});

test('drops drafts, restricted, unlisted, and out-of-scope articles', async () => {
  const changes = [
    { state: 'draft' }, { help_center_audience: 'restricted' }, { help_center_audience: undefined }, { parent_ids: [] },
    { url: 'https://help.example.com/other-center/en/articles/12-weekly-reports' },
    { url: `${published.url}?token=private` }, { id: '99' }, { type: 'internal_article' },
  ];
  for (const change of changes) {
    assert.deepEqual(await readIntercomSources(env, async () => Response.json({ ...published, ...change })), []);
  }
});

test('strips HTML if Intercom returns no Markdown', async () => {
  const article = { ...published, body_markdown: null, body: '<p>Open Reports &amp; Filters.</p><script>hidden</script><p>Export &#67;SV.</p>' };
  assert.equal((await readIntercomSources(env, async () => Response.json(article)))[0].text, 'Open Reports & Filters.\nExport CSV.');
});

test('rejects invalid configuration and HTTP failures and drops missing articles', async () => {
  await assert.rejects(readIntercomSources({ ...env, INTERCOM_REGION: 'bad' }, () => assert.fail('Unexpected API request')), /valid region/);
  await assert.rejects(readIntercomSources(env, async () => new Response(null, { status: 302 })), /HTTP 302/);
  await assert.rejects(readIntercomSources(env, async () => new Response(null, { status: 429 })), /HTTP 429/);
  assert.deepEqual(await readIntercomSources(env, async () => new Response(null, { status: 404 })), []);
});
