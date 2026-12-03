import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { Domain } from '../src/domain.js';
import { publishLinkedIn, uploadLinkedInCover } from '../src/linkedin.js';
import { SocialPublishing } from '../src/social.js';
import { createSocialProvider } from '../src/social-provider.js';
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

test('social jobs wait for the public blog, publish once per destination, and preserve independent outcomes', async t => {
  const { store } = await testDatabase(t);
  const workspace = 'social-workspace';
  await store.createWorkspace(workspace, 'Social test');
  const domain = new Domain(store, { ready: false });
  const site = await domain.saveSite(workspace, website());
  const sent = [];
  let live = false;
  const destinations = ['facebook', 'linkedin', 'instagram', 'reddit', 'youtube', 'tiktok'];
  const provider = createSocialProvider({ FACEBOOK_PAGE_CONNECTIONS: JSON.stringify({ [site.id]: { pageId: '123', accessToken: 'page-token' } }) }, async (url, request) => {
    assert.equal(request.headers.Authorization, 'Bearer page-token');
    if (request.method === 'GET') return Response.json({ id: '123', name: 'Test Page' });
    assert.match(url, /\/123\/feed$/);
    sent.push(Object.fromEntries(request.body));
    return Response.json({ id: '123_456' });
  });
  const content = validArticle({ coverImage: { url: 'https://example.org/cover.webp', alt: 'Publishing workflow' } });
  domain.social = new SocialPublishing(store, { provider, fetch: async () => ({ status: 200, type: 'text/html', body: `<h1>${live ? content.title : 'Blog home'}</h1>` }) });
  await assert.rejects(domain.social.configure(workspace, site, { platforms: ['facebook'], path: '//example.org/{slug}' }), { status: 400 });
  await domain.social.configure(workspace, site, { platforms: destinations, path: '/blog/{slug}.html', subreddit: 'permitted_sub', enabled: true });
  const view = async () => (await domain.social.view(workspace, await domain.need('site', workspace, site.id))).posts;
  const byPlatform = async () => Object.fromEntries((await view()).map(post => [post.platform, post]));
  const topic = await domain.createTopic(workspace, site.id, { title: content.title });
  const draft = await domain.createDraft(workspace, topic.id);
  const article = await domain.saveArticle(workspace, draft.id, { revision: draft.revision, content });
  assert.equal((await view()).length, 6);
  assert.ok((await view()).every(p => p.status === 'draft' && !('profileFingerprint' in p)));
  const { linkedin } = await byPlatform();
  assert.match(linkedin.text, /^How does a reviewed publishing workflow work\?\n\n/);
  assert.match(linkedin.text, /• What should reviewers check\?/);
  assert.match(linkedin.text, /Who reviews\?\n\nRead the full article\nhttps:\/\/example\.com\/blog\//);
  assert.match(linkedin.text, /#PublishingWorkflow\b/);
  assert.equal(linkedin.mediaUrl, content.coverImage.url);
  const ytDraft = (await byPlatform()).youtube;
  await assert.rejects(domain.social.edit(workspace, 'other-site', ytDraft.id, { text: 'Video description' }), { status: 404 });
  await domain.social.edit(workspace, site.id, ytDraft.id, { text: 'Video description', mediaUrl: 'https://example.org/article.mp4' });
  assert.equal(await store.acquireWorker(), true);
  await domain.social.run();
  assert.equal(sent.length, 0);
  await domain.transition(workspace, article.id, 'approve', { revision: article.revision, evidenceReviewed: true }, 'editor');
  const due = new Date(Date.now() + 100000);
  await domain.transition(workspace, article.id, 'schedule', { revision: article.revision, scheduledAt: due.toISOString() }, 'editor');
  assert.deepEqual(await domain.publishDue(due), { published: 1 });
  await domain.social.run();
  assert.equal(sent.length, 0);
  live = true;
  // Make the queued requests due without waiting for the backoff interval.
  for (const post of await view()) {
    if (post.status !== 'queued') continue;
    const [row] = await store.query('SELECT payload FROM social_posts WHERE id=?', [post.id]);
    const full = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
    await domain.social.save(workspace, { ...full, nextAt: new Date(0).toISOString() });
  }
  await domain.social.run();
  await domain.social.run();
  await domain.social.run();
  const posts = await byPlatform();
  assert.equal(posts.facebook.status, 'published');
  for (const platform of destinations.filter(value => value !== 'facebook')) assert.equal(posts[platform].status, 'manual');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].link, 'https://example.com/blog/reviewed-publishing-workflow.html');
  assert.equal(sent[0].published, 'true');
  assert.match(sent[0].message, /^How does a reviewed publishing workflow work\?/);
  assert.match(sent[0].message, /• What should reviewers check\?/);
  assert.ok(sent[0].message.includes(sent[0].link));
  assert.match(sent[0].message, /#PublishingWorkflow\b/);
  assert.deepEqual(await domain.social.publishedArticleIds(workspace), { facebook: new Set([article.id]), linkedin: new Set() });
  await assert.rejects(domain.social.edit(workspace, site.id, posts.instagram.id, { text: 'Instagram caption', queue: true }), { status: 409 });
  await domain.transition(workspace, article.id, 'unpublish', { revision: article.revision }, 'editor');
  await domain.social.run();
  assert.equal((await byPlatform()).instagram.status, 'cancelled');
  assert.equal(sent.length, 1);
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
