import test from 'node:test';
import assert from 'node:assert/strict';
import { testDatabase } from './mysql-helper.js';
import { createApp } from '../src/server.js';
import { createImageProvider } from '../src/image-provider.js';
import { createRelay } from '../src/relay.js';
import { website, validArticle } from './helpers.js';

test('REST API: auth, tenant isolation, revision workflow, publication, key rotation, and safe errors', async t => {
  const db = await testDatabase(t, false);
  const imageProvider = { ...createImageProvider(), read: async name => name === 'a1.jpg' ? Buffer.from('cover') : null };
  const app = await createApp({ database: db.url, origin: 'http://localhost', workers: false, provider: { ready: false, models: {} }, imageProvider });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); t.after(async () => { await app.close(); await db.cleanup(); });
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const cover = await fetch(origin + '/media/a1.jpg', { method: 'HEAD' });
  assert.equal(cover.status, 200);
  assert.equal(cover.headers.get('content-type'), 'image/jpeg');
  assert.equal(await cover.text(), '');
  for (const path of ['/automation', '/overview', '/websites', '/topics', '/articles', '/calendar', '/activity', '/delivery-api', '/mcp-connection', '/relay-publishing', '/knowledge', '/newsroom', '/articles/example-id']) {
    const routed = await fetch(origin + path);
    assert.equal(routed.status, 200);
    assert.match(routed.headers.get('content-type'), /text\/html/);
    const html = await routed.text();
    assert.match(html, /<div id="app">/);
    assert.match(html, /rel="icon"[^>]+href="\/favicon\.png\?v=[a-f0-9]{12}"/);
    assert.match(html, /src="\/app\.js\?v=[a-f0-9]{12}"/);
    assert.match(html, /href="\/style\.css\?v=[a-f0-9]{12}"/);
  }
  for (const path of ['/autoblog-logo.png', '/favicon.png']) {
    const asset = await fetch(origin + path);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await asset.arrayBuffer()).readUInt32BE(0), 0x89504e47);
  }
  async function call(path, { method = 'GET', cookie, input, bearer, headers = {} } = {}) {
    const response = await fetch(origin + path, { method, headers: { 'content-type': 'application/json', 'x-autoblog-client': 'admin', ...(cookie ? { cookie } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers }, ...(input ? { body: JSON.stringify(input) } : {}) });
    return { response, status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  assert.equal((await call('/api/dashboard')).status, 401);
  assert.equal((await call('/api/delivery-documentation')).status, 401);
  assert.equal((await call('/api/auth/register', { method: 'POST', input: { email: 'a@example.com', password: 'long-test-password', name: 'Workspace A' }, headers: { origin: 'https://attacker.example' } })).status, 403);
  assert.equal((await call('/api/auth/login', { method: 'POST', input: { email: 'missing@example.com', password: 'long-test-password' }, headers: { origin: 'http://127.0.0.1' } })).status, 401);
  assert.equal((await call('/api/auth/login', { method: 'POST', input: { email: 'missing@example.com', password: 'long-test-password' }, headers: { origin: 'http://localhost' } })).status, 401);
  const first = await call('/api/auth/register', { method: 'POST', input: { email: 'a@example.com', password: 'long-test-password', name: 'Workspace A' } });
  const documentation = await call('/api/delivery-documentation', { cookie: first.cookie });
  assert.equal(documentation.status, 200);
  assert.match(documentation.body.guide, /Article listing/);
  assert.equal(Object.keys(documentation.body.openapi.paths).length, 2);
  assert.equal(first.status, 200); assert.ok(first.response.headers.get('set-cookie').includes('HttpOnly'));
  assert.ok(!JSON.stringify(first.body).includes('password'));
  const second = await call('/api/auth/register', { method: 'POST', input: { email: 'b@example.com', password: 'another-test-password', name: 'Workspace B' } });
  const site = (await call('/api/sites', { cookie: first.cookie, method: 'POST', input: website() })).body.site;
  const setupLookup = '/api/site-settings/suggestions';
  assert.equal((await call(setupLookup, { method: 'POST', input: { url: site.url } })).status, 401);
  const previousFetcher = app.domain.knowledge.fetch;
  app.domain.knowledge.fetch = async (url, origin) => {
    assert.equal(url, 'https://example.com/');
    assert.equal(origin, 'https://example.com');
    return { status: 200, type: 'text/html', url,
      body: '<meta name="audience" content="Product teams"><meta name="theme-color" content="#345678"><title>Example</title><a href="/services">Services</a>' };
  };
  const suggested = await call(setupLookup, { method: 'POST', cookie: first.cookie, input: { url: site.url } });
  assert.equal(suggested.status, 200);
  assert.equal(suggested.body.suggestions.audience, 'Product teams');
  assert.match(suggested.body.suggestions.imageStyle, /#345678/);
  assert.equal(suggested.body.suggestions.approvedLinks[0].url, 'https://example.com/services');
  app.domain.knowledge.fetch = previousFetcher;
  const relayPath = `/api/sites/${site.id}/relay`;
  assert.equal((await call(relayPath)).status, 401);
  assert.equal((await call(relayPath, { cookie: second.cookie })).status, 404);
  assert.equal((await call(relayPath + '/accounts', { cookie: second.cookie })).status, 404);
  const relaySettings = { relayTargets: {}, path: '/blog/{slug}', enabled: false };
  assert.equal((await call(relayPath, { method: 'PUT', cookie: second.cookie, input: relaySettings })).status, 404);
  assert.equal((await call(relayPath, { method: 'PUT', cookie: first.cookie, input: { ...relaySettings, enabled: true } })).status, 400);
  const savedRelay = await call(relayPath, { method: 'PUT', cookie: first.cookie, input: relaySettings });
  assert.equal(savedRelay.status, 200);
  assert.deepEqual(savedRelay.body.settings, { relayTargets: {}, path: '/blog/{slug}', enabled: false });
  const relayKey = 'smm_fixture_primary';
  const account = { id: '44444444-4444-4444-4444-444444444444', provider: 'facebook', label: 'Relay Page' };
  const relayEnv = { RELAY_ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64url') };
  const request = async (url, options) => {
    const req = new Request(url, options);
    if (req.headers.get('authorization') !== 'Bearer ' + relayKey) return new Response(null, { status: 401 });
    if (req.method === 'GET') return new Response(null, { status: 405 });
    const { id, method, params } = await req.json();
    if (id === undefined) return new Response(null, { status: 202 });
    const result = method === 'initialize'
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Relay fixture', version: '1' } }
      : { content: [{ type: 'text', text: JSON.stringify([account]) }] };
    return Response.json({ jsonrpc: '2.0', id, result });
  };
  app.domain.social.relay = createRelay(relayEnv, request, app.store);
  const relayConnection = '/api/relay/connection';
  assert.equal((await call(relayConnection, { method: 'PUT', input: { apiKey: relayKey } })).status, 401);
  assert.equal((await call(relayConnection, { method: 'PUT', cookie: first.cookie, input: { apiKey: relayKey }, headers: { origin: 'https://attacker.example' } })).status, 403);
  const firstWorkspace = (await call('/api/auth/me', { cookie: first.cookie })).body.user.workspace;
  const secondWorkspace = (await call('/api/auth/me', { cookie: second.cookie })).body.user.workspace;
  const connected = await call(relayConnection, { method: 'PUT', cookie: first.cookie, input: { apiKey: relayKey, workspace: secondWorkspace } });
  assert.deepEqual(connected.body, { accounts: [account] });
  const [credential] = await app.store.query('SELECT workspace_id, encrypted_key FROM relay_credentials');
  assert.equal(credential.workspace_id, firstWorkspace);
  assert.ok(!credential.encrypted_key.includes(relayKey));
  const replacement = await call(relayConnection, { method: 'PUT', cookie: first.cookie, input: { apiKey: 'smm_fixture_rejected' } });
  assert.equal(replacement.status, 400);
  assert.doesNotMatch(JSON.stringify(replacement.body), /smm_fixture_rejected/);
  app.domain.social.relay = createRelay(relayEnv, request, app.store);
  assert.equal(await app.domain.social.relay.configured(secondWorkspace), false);
  assert.deepEqual((await call(relayPath + '/accounts', { cookie: first.cookie })).body.accounts, [account]);
  assert.equal((await call(relayPath, { cookie: first.cookie })).body.relayConfigured, true);
  assert.equal((await call(`/api/sites/${site.id}/key`, { cookie: second.cookie, method: 'POST', input: {} })).status, 404);
  assert.equal((await call(`/api/sites/${site.id}/knowledge`, { cookie: second.cookie })).status, 404);
  assert.equal((await call(`/api/sites/${site.id}/knowledge/sync`, { cookie: second.cookie, method: 'POST', input: {} })).status, 404);
  assert.equal((await call(`/api/sites/${site.id}/knowledge`)).status, 401);
  let crawlCalls = 0;
  app.domain.knowledge.fetch = async () => { crawlCalls++; throw new Error('Crawling must happen in the worker.'); };
  const sync = await call(`/api/sites/${site.id}/knowledge/sync`, { cookie: first.cookie, method: 'POST', input: {} });
  assert.equal(sync.status, 202); assert.equal(sync.body.knowledge.status, 'queued'); assert.equal(crawlCalls, 0);
  const knowledge = await call(`/api/sites/${site.id}/knowledge`, { cookie: first.cookie });
  assert.equal(knowledge.status, 200); assert.deepEqual(knowledge.body.pages, []);
  assert.equal((await call(`/api/sites/${site.id}/knowledge/document`, { cookie: first.cookie })).status, 404);
  assert.deepEqual((await call(`/api/sites/${site.id}/knowledge/search?q=services`, { cookie: first.cookie })).body.passages, []);

  const { key } = (await call(`/api/sites/${site.id}/key`, { cookie: first.cookie, method: 'POST', input: {} })).body;
  const topicResponse = await call(`/api/sites/${site.id}/topics`, { cookie: first.cookie, method: 'POST', input: { title: 'A useful test topic?' } });
  assert.equal(topicResponse.status, 201);
  const topic = topicResponse.body.topic;
  assert.equal((await call(`/api/sites/${site.id}/topics`, { cookie: first.cookie, method: 'POST', input: { title: 'A useful test topic!' } })).status, 409);
  assert.equal((await call(`/api/topics/${topic.id}/generate`, { cookie: first.cookie, method: 'POST', input: {} })).status, 503);
  const article = (await call(`/api/topics/${topic.id}/draft`, { cookie: first.cookie, method: 'POST', input: {} })).body.article;
  assert.equal((await call(`/api/articles/${article.id}`, { cookie: second.cookie })).status, 404);
  assert.equal((await call(`/api/v1/sites/${site.id}/articles`, { bearer: key })).body.total, 0);
  const saved = await call(`/api/articles/${article.id}`, { cookie: first.cookie, method: 'PUT', input: { revision: 1, content: validArticle() } });
  assert.equal(saved.body.article.validation.valid, true);
  assert.equal((await call(`/api/articles/${article.id}/approve`, { cookie: first.cookie, method: 'POST', input: { revision: 2, evidenceReviewed: true } })).status, 200);
  const due = new Date(Date.now() + 60000);
  assert.equal((await call(`/api/articles/${article.id}/schedule`, { cookie: first.cookie, method: 'POST', input: { revision: 2, scheduledAt: due.toISOString() } })).status, 200);
  await app.domain.publishDue(due);
  const delivery = await call(`/api/v1/sites/${site.id}/articles`, { bearer: key });
  assert.equal(delivery.body.total, 1); assert.match(delivery.body.articles[0].html, /<article\b/);
  assert.equal((await call(`/api/v1/sites/${site.id}/articles/reviewed-publishing-workflow`, { bearer: key })).status, 200);
  assert.equal((await call(`/api/v1/sites/${site.id}/articles?limit=-1`, { bearer: key })).status, 400);
  assert.equal((await call('/api/dashboard', { cookie: second.cookie })).body.articles.length, 0);
  assert.equal((await call(`/api/articles/${article.id}/unpublish`, { cookie: second.cookie, method: 'POST', input: { revision: 2 } })).status, 404);
  assert.equal((await call(`/api/articles/${article.id}/unpublish`, { cookie: first.cookie, method: 'POST', input: { revision: 1 } })).status, 409);
  const unpublished = await call(`/api/articles/${article.id}/unpublish`, { cookie: first.cookie, method: 'POST', input: { revision: 2 } });
  assert.equal(unpublished.status, 200);
  assert.equal(unpublished.body.article.status, 'draft');
  assert.equal((await call(`/api/v1/sites/${site.id}/articles`, { bearer: key })).body.total, 0);
  assert.equal((await call(`/api/v1/sites/${site.id}/articles/reviewed-publishing-workflow`, { bearer: key })).status, 404);
  assert.equal((await call(`/api/articles/${article.id}`, { cookie: first.cookie })).status, 200);
  await call(`/api/sites/${site.id}/key`, { cookie: first.cookie, method: 'POST', input: {} });
  assert.equal((await call(`/api/v1/sites/${site.id}/articles`, { bearer: key })).status, 401);
  const taaweel = (await call('/api/sites',{cookie:first.cookie,method:'POST',input:website({url:'https://taaweel.snapkodex.com/',approvedLinks:[]})})).body.site;
  const base='/api/sites/'+taaweel.id;
  for (const action of ['/newsroom','/explore']) {
    assert.equal((await call(base+action)).status,401);
    assert.equal((await call(base+action,{cookie:second.cookie})).status,404);
    assert.equal((await call(base+action,{cookie:first.cookie})).status,200);
  }
  assert.equal((await call(base+'/newsroom/schedule',{cookie:first.cookie,method:'PUT',input:{time:'16:00'}})).status,200);
  assert.equal((await call(base+'/newsroom',{cookie:first.cookie})).body.dailyTime,'16:00');
  await call('/api/auth/logout', { cookie: first.cookie, method: 'POST', input: {} });
  assert.equal((await call('/api/dashboard', { cookie: first.cookie })).status, 401);
});
