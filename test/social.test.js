import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { Domain } from '../src/domain.js';
import { publishLinkedIn, uploadLinkedInCover } from '../src/linkedin.js';
import { SocialPublishing } from '../src/social.js';
import { randomUUID } from 'node:crypto';
import { createRelay } from '../src/relay.js';
import { testDatabase } from './mysql-helper.js';
import { validArticle, website } from './helpers.js';

test('Relay routes one account per platform, replays timeouts exactly, and checks History for confirmation', async t => {
  const { store } = await testDatabase(t);
  const workspace = '11111111-1111-1111-1111-111111111111';
  const account = { id: '22222222-2222-2222-2222-222222222222', provider: 'linkedin', label: 'Test profile' };
  const submissions = [];
  let linkedInStatus = 'submitted';
  const outcome = () => ({ id: 'relay-submission', results: [
    { provider: 'linkedin', accountId: 'another-account', status: 'published', id: 'urn:li:share:789' },
    { provider: 'linkedin', accountId: account.id, status: linkedInStatus, id: 'urn:li:share:123' }
  ] });
  const relay = createRelay({ RELAY_WORKSPACE_ID: workspace, RELAY_API_KEY: 'smm_local_fixture' }, async (url, options) => {
    const request = new Request(url, options);
    assert.equal(request.url, 'https://smm.snapkodex.com/mcp');
    assert.equal(request.headers.get('authorization'), 'Bearer smm_local_fixture');
    if (request.method === 'GET') return new Response(null, { status: 405 });
    const { id, method, params } = await request.json();
    if (id === undefined) return new Response(null, { status: 202 });
    const reply = result => Response.json({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Relay fixture', version: '1' } });
    const toolResult = data => reply({ content: [{ type: 'text', text: JSON.stringify(data) }] });
    if (params.name === 'list_accounts') return toolResult([account, { ...account, provider: 'tiktok' }]);
    if (params.name === 'list_posts') return toolResult([outcome()]);
    assert.equal(params.name, 'publish_post');
    submissions.push(params.arguments);
    if (submissions.length === 1) throw new Error('Simulated timeout after Relay receives the request');
    return toolResult(outcome());
  });
  await store.createWorkspace(workspace, 'Relay test');
  const domain = new Domain(store, { ready: false });
  const site = await domain.saveSite(workspace, website());
  const content = validArticle();
  let live = false;
  domain.social = new SocialPublishing(store, { relay, fetch: async () => ({
    status: 200, type: 'text/html', body: `<h1>${live ? content.title : 'Blog home'}</h1>`
  }) });
  await assert.rejects(domain.social.relayAccounts('33333333-3333-3333-3333-333333333333'), { status: 409 });
  assert.deepEqual(await domain.social.relayAccounts(workspace), [account]);
  const settings = { platforms: ['linkedin'], path: '/blog/{slug}', enabled: true };
  await assert.rejects(domain.social.configure(workspace, site, { ...settings, relayTargets: { facebook: account.id } }), { status: 400 });
  await domain.social.configure(workspace, site, { ...settings, relayTargets: { linkedin: account.id } });
  const topic = await domain.createTopic(workspace, site.id, { title: content.title });
  const draft = await domain.createDraft(workspace, topic.id);
  const article = await domain.saveArticle(workspace, draft.id, { revision: draft.revision, content });
  await domain.transition(workspace, article.id, 'approve', { revision: article.revision, evidenceReviewed: true }, 'editor');
  const due = new Date(Date.now() + 100000);
  await domain.transition(workspace, article.id, 'schedule', { revision: article.revision, scheduledAt: due.toISOString() }, 'editor');
  assert.deepEqual(await domain.publishDue(due), { published: 1 });
  const current = () => domain.need('site', workspace, site.id);
  const postView = async () => (await domain.social.view(workspace, await current())).posts;
  const runDue = async () => {
    const [row] = await store.query('SELECT payload FROM social_posts WHERE site_id=?', [site.id]);
    const stored = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
    await domain.social.save(workspace, { ...stored, nextAt: new Date(0).toISOString() });
    await domain.social.run();
  };
  assert.equal(await store.acquireWorker(), true);
  await domain.social.run();
  assert.equal(submissions.length, 0);
  live = true;
  await runDue();
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0].targets, [account.id]);
  assert.match(submissions[0].text, /https:\/\/example\.com\/blog\//);
  const [queued] = await postView();
  assert.equal(queued.status, 'queued');
  assert.equal(submissions[0].idempotencyKey, `autoblog:${site.id}:${queued.id}`);
  assert.equal('relayArguments' in queued, false);
  await runDue();
  assert.deepEqual(submissions, [submissions[0], submissions[0]]);
  const [pending] = await postView();
  assert.equal(pending.status, 'pending');
  assert.equal(pending.relayStatus, 'submitted');
  assert.equal(pending.relaySubmissionId, 'relay-submission');
  assert.equal((await domain.social.publishedArticleIds(workspace)).linkedin.size, 0);
  linkedInStatus = 'published';
  await runDue();
  const [published] = await postView();
  assert.equal(published.status, 'published');
  assert.equal(published.externalPostId, 'urn:li:share:123');
  assert.equal(published.postUrl, 'https://www.linkedin.com/feed/update/urn:li:share:123/');
  assert.equal((await domain.social.publishedArticleIds(workspace)).linkedin.has(article.id), true);
  assert.equal(submissions.length, 2);
});

test('legacy direct jobs stop and previous publication remains visible in Relay history', async t => {
  const { store } = await testDatabase(t);
  const workspace = randomUUID();
  await store.createWorkspace(workspace, 'Previous integration');
  const domain = new Domain(store, { ready: false });
  const site = await domain.saveSite(workspace, website());
  const current = await domain.need('site', workspace, site.id);
  current.social = { enabled: true, platforms: ['facebook', 'linkedin'], path: '/blog/{slug}' };
  await store.put('site', workspace, site.id, current);
  const topic = await domain.createTopic(workspace, site.id, { title: 'Legacy direct post' });
  const article = await domain.createDraft(workspace, topic.id);
  const nextAt = new Date(0).toISOString();
  for (const [platform, status] of [['facebook', 'queued'], ['linkedin', 'published']]) {
    const post = { id: randomUUID(), siteId: site.id, articleId: article.id, platform, status, nextAt };
    await store.query('INSERT INTO social_posts (id,workspace_id,site_id,article_id,platform,destination,status,next_at,payload) VALUES (?,?,?,?,?,?,?,?,?)',
      [post.id, workspace, site.id, article.id, platform, '', status, nextAt, JSON.stringify(post)]);
  }

  assert.equal(await store.acquireWorker(), true);
  await domain.social.run();
  const { posts, settings } = await domain.social.view(workspace, current);
  assert.equal(settings.enabled, false);
  assert.equal(posts.find(post => post.platform === 'facebook').status, 'cancelled');
  assert.equal(posts.find(post => post.platform === 'linkedin').status, 'published');
  assert.equal((await domain.social.publishedArticleIds(workspace)).linkedin.has(article.id), true);
});

test('LinkedIn uses clickable article cards for profiles and Pages', async () => {
  const cover = await sharp({ create: { width: 24, height: 12, channels: 3, background: 'teal' } }).webp().toBuffer();
  const account = { memberId: 'member-1', token: 'test-token', pageAccess: true };
  const download = async (url, origin) => {
    assert.equal(url, 'https://cdn.example.com/cover.webp');
    assert.equal(origin, 'https://cdn.example.com');
    return { status: 200, type: 'image/webp', body: cover };
  };
  const uploadUrl = 'https://www.linkedin.com/dms-uploads/example';
  const thumbnail = 'urn:li:image:image1';
  for (const { destination, hasCover } of [
    { destination: '', hasCover: true },
    { destination: 'urn:li:organization:123', hasCover: true },
    { destination: '', hasCover: false }
  ]) {
    const author = destination || 'urn:li:person:member-1';
    const post = { destination, mediaUrl: 'https://cdn.example.com/cover.webp', title: 'Cover test', previewDescription: 'A short description', text: 'Read this (guide) https://example.com/blog/cover #SaaS', articleUrl: 'https://example.com/blog/cover' };
    const calls = [];
    const request = async (url, options) => {
      calls.push(url);
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      if (url.endsWith('=initializeUpload')) {
        assert.equal(JSON.parse(options.body).initializeUploadRequest.owner, author);
        return Response.json({ value: { image: thumbnail, uploadUrl } });
      }
      if (url === uploadUrl) {
        assert.equal(options.method, 'PUT');
        assert.equal(options.redirect, 'error');
        assert.equal((await sharp(options.body).metadata()).format, 'jpeg');
        return new Response(null, { status: 201 });
      }
      const body = JSON.parse(options.body);
      assert.equal(body.author, author);
      if (hasCover) {
        assert.equal(url, 'https://api.linkedin.com/rest/posts');
        assert.ok(options.headers['LinkedIn-Version']);
        assert.deepEqual(body.content.article, { source: post.articleUrl, title: post.title, description: post.previewDescription, thumbnail });
        assert.equal(body.commentary, String.raw`Read this \(guide\) https://example.com/blog/cover #SaaS`);
      } else {
        assert.equal(url, 'https://api.linkedin.com/v2/ugcPosts');
        const share = body.specificContent['com.linkedin.ugc.ShareContent'];
        assert.equal(share.shareMediaCategory, 'ARTICLE');
        assert.deepEqual(share.media, [{
          status: 'READY', originalUrl: post.articleUrl, title: { text: post.title },
          description: { text: post.previewDescription }
        }]);
        assert.equal(share.shareCommentary.text, post.text);
      }
      return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:ugcPost:123' } });
    };
    const coverId = hasCover ? await uploadLinkedInCover(account, post, download, request) : '';
    assert.equal((await publishLinkedIn(account, { ...post, coverId }, request)).id, 'urn:li:ugcPost:123');
    assert.equal(calls.length, hasCover ? 3 : 1);
  }
});
