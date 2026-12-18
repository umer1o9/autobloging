import { randomUUID } from 'node:crypto';
import { load } from 'cheerio';
import { fetchWebsite } from './website-fetch.js';
import { createRelay, relayPlatforms, relayPostUrl } from './relay.js';

const time = () => new Date().toISOString();
const after = ms => new Date(Date.now() + ms).toISOString();
const parse = payload => typeof payload === 'string' ? JSON.parse(payload) : payload;
const problem = (status, message) => Object.assign(new Error(message), { status });
const plain = value => String(value || '').replace(/\s+/g, ' ').trim();
const clip = (value, limit) => Array.from(value).slice(0, limit).join('');

function articleSocialCaption(content, articleUrl) {
  if (content.category==='News') return [plain(content.title),clip(plain(content.excerpt),400),articleUrl].join('\n\n');
  const unique = lines => [...new Map(lines.filter(Boolean).map(line => [line.toLowerCase(), line])).values()];
  const questions = unique((content.faqs || []).map(item => plain(item.question))).slice(0, 2)
    .map(question => clip(question, 149).replace(/[.!?…]+$/, '') + '?');
  const title = plain(content.title);
  const lead = title.endsWith('?') ? title : questions.shift() || title;
  const summary = clip(plain(content.excerpt || content.directAnswer || content.metaDescription), 400);
  const keyword = plain(content.primaryKeyword);
  const keywordLine = keyword && ![lead, title, summary].join(' ').toLowerCase().includes(keyword.toLowerCase())
    ? 'This guide covers ' + clip(keyword, 100) + '.' : '';
  const takeaways = unique((content.sections || []).map(section => plain(section.heading))).slice(0, 3)
    .map(heading => '• ' + clip(heading, 110));
  const tags = unique([keyword, ...(content.tags || []), content.category].map(tag =>
    (plain(tag).match(/[\p{L}\p{N}]+/gu) || []).map(word => word[0].toUpperCase() + word.slice(1)).join('')
  ).filter(tag => tag.length <= 48 && /\p{L}/u.test(tag))).slice(0, 5).map(tag => '#' + tag);
  return [
    lead,
    [lead !== title ? title : '', summary, keywordLine].filter(Boolean).join('\n'),
    takeaways.length ? ['In the guide', ...takeaways].join('\n') : '',
    questions.find(question => question.toLowerCase() !== lead.toLowerCase()) || 'What has worked for your team?',
    'Read the full article\n' + articleUrl,
    tags.join(' ')
  ].filter(Boolean).join('\n\n');
}

export class SocialPublishing {
  constructor(store, { relay = createRelay(process.env, undefined, store), fetch = fetchWebsite } = {}) {
    this.store = store;
    this.relay = relay;
    this.fetch = fetch;
  }

  relayTarget(site, platform) {
    return site?.social?.platforms?.includes(platform) ? site.social.relayTargets?.[platform] : undefined;
  }

  destinationEnabled(site, post) {
    return !!post.relayAccountId && site?.social?.enabled === true &&
      this.relayTarget(site, post.platform)?.id === post.relayAccountId;
  }

  async relayAccounts(workspace) {
    if (!await this.relay.configured(workspace)) throw problem(409, 'Add a Relay API key to this workspace first.');
    try { return await this.relay.accounts(workspace); }
    catch { throw problem(502, 'Could not verify Relay. Check the server API key and Relay MCP endpoint.'); }
  }

  async publishedArticleIds(workspace) {
    const rows = await this.store.query(
      "SELECT DISTINCT article_id AS articleId, platform FROM social_posts WHERE workspace_id=? AND platform IN ('facebook','linkedin') AND status='published'",
      [workspace]
    );
    const published = { facebook: new Set(), linkedin: new Set() };
    for (const { articleId, platform } of rows) published[platform].add(articleId);
    return published;
  }

  async view(workspace, site) {
    const rows = await this.store.query('SELECT payload FROM social_posts WHERE workspace_id=? AND site_id=? ORDER BY next_at DESC,id DESC LIMIT 100', [workspace, site.id]);
    return { settings: {
      enabled: site.social?.enabled === true && relayPlatforms.some(platform => this.relayTarget(site, platform)),
      relayTargets: Object.fromEntries(relayPlatforms.filter(platform => this.relayTarget(site, platform)).map(platform => [platform, this.relayTarget(site, platform)])),
      path: site.social?.path || ''
    }, relayConfigured: await this.relay.configured(workspace), posts: rows.map(({ payload }) => {
      const { profileFingerprint, relayArguments, ...post } = parse(payload);
      return { ...post, ...(relayArguments ? { relayAttempted: true } : {}) };
    }) };
  }

  async configure(workspace, site, input) {
    const requestedTargets = input.relayTargets ?? {};
    if (!requestedTargets || typeof requestedTargets !== 'object' || Array.isArray(requestedTargets) ||
      Object.entries(requestedTargets).some(([platform, id]) => !relayPlatforms.includes(platform) || typeof id !== 'string')) {
      throw problem(400, 'Choose a Relay account for Facebook or LinkedIn.');
    }
    const targetsToVerify = relayPlatforms.filter(platform => requestedTargets[platform]);
    const relayTargets = {};
    if (targetsToVerify.length) {
      const accounts = await this.relayAccounts(workspace);
      for (const platform of targetsToVerify) {
        const account = accounts.find(item => item.provider === platform && item.id === requestedTargets[platform]);
        if (!account) throw problem(400, 'Choose an account from the Relay connection for this workspace.');
        relayTargets[platform] = account;
      }
    }
    const path = String(input.path || '').trim();
    if ((path || targetsToVerify.length) && (!/^\/[a-zA-Z0-9/_-]*\{slug\}[a-zA-Z0-9/_.-]*$/.test(path) || path.startsWith('//') || path.length > 180)) {
      throw problem(400, 'Enter a public article path such as /blog/{slug} or /blog/{slug}.html.');
    }
    const enabled = input.enabled === true;
    if (enabled && !targetsToVerify.length) throw problem(400, 'Select a Relay account to enable automatic publishing.');
    await this.store.transaction(async () => {
      const current = await this.store.get('site', workspace, site.id);
      if (!current) throw problem(404, 'Website not found.');
      current.social = { enabled, platforms: targetsToVerify, relayTargets, path };
      await this.store.put('site', workspace, site.id, current);
      await this.store.audit(workspace, site.id, 'social.settings_updated', site.id);
    }, workspace);
  }

  async save(workspace, post) {
    await this.store.query('UPDATE social_posts SET status=?,next_at=?,payload=? WHERE workspace_id=? AND id=?',
      [post.status, post.nextAt, JSON.stringify(post), workspace, post.id]);
  }

  async hasLegacySubmission(workspace, articleId, platform) {
    const rows = await this.store.query(
      "SELECT payload FROM social_posts WHERE workspace_id=? AND article_id=? AND platform=? AND status IN ('sending','pending','published','uncertain')",
      [workspace, articleId, platform]
    );
    return rows.some(({ payload }) => !parse(payload).relayAccountId);
  }

  async cancelQueued(workspace, articleId) {
    const rows = await this.store.query("SELECT payload FROM social_posts WHERE workspace_id=? AND article_id=? AND status IN ('queued','needs_attention','manual')", [workspace, articleId]);
    for (const { payload } of rows) {
      const post = parse(payload);
      if (!post.relayArguments) await this.save(workspace, { ...post, status: 'cancelled', error: 'The article was unpublished.' });
    }
  }

  async prepare(workspace, site, article, publish = false) {
    const targets = relayPlatforms.map(platform => this.relayTarget(site, platform)).filter(Boolean);
    if (!targets.length || !article.content.slug) return;
    const articleUrl = new URL((article.news ? '/news/{slug}' : site.social.path).replace('{slug}', encodeURIComponent(article.content.slug)), site.url).href;
    const title = plain(article.content.title);
    const caption = articleSocialCaption(article.content, articleUrl);
    for (const target of targets) {
      const platform = target.provider;
      const destination = '';
      const [row] = await this.store.query('SELECT payload FROM social_posts WHERE article_id=? AND platform=? AND destination=?', [article.id, platform, destination]);
      const previous = row && parse(row.payload);
      if (previous && (!['draft', 'cancelled'].includes(previous.status) || previous.providerId || previous.relayArguments)) continue;
      if (await this.hasLegacySubmission(workspace, article.id, platform)) continue;
      const fingerprint = await this.relay.fingerprint(workspace, target.id);
      const release = publish && site.social.enabled && fingerprint;
      const edited = previous?.edited === true && previous.revision === article.revision && previous.articleUrl === articleUrl;
      const post = {
        id: previous?.id || randomUUID(), siteId: site.id, articleId: article.id, platform, destination,
        destinationName: target.label, relayAccountId: target.id, title, articleUrl,
        text: edited ? previous.text : caption, edited,
        status: release ? 'queued' : 'draft', nextAt: time(), attempts: 0,
        revision: article.revision, profileFingerprint: release ? fingerprint : null,
      };
      if (previous) await this.save(workspace, post);
      else await this.store.query('INSERT INTO social_posts (id,workspace_id,site_id,article_id,platform,destination,status,next_at,payload) VALUES (?,?,?,?,?,?,?,?,?)',
        [post.id, workspace, site.id, article.id, platform, destination, post.status, post.nextAt, JSON.stringify(post)]);
    }
  }

  async edit(workspace, siteId, id, input) {
    await this.store.transaction(async () => {
      const [row] = await this.store.query('SELECT payload FROM social_posts WHERE id=? AND workspace_id=? AND site_id=?', [id, workspace, siteId]);
      if (!row) throw problem(404, 'Social post not found.');
      const post = parse(row.payload);
      if (!post.relayAccountId || !['draft', 'needs_attention'].includes(post.status) || post.relayArguments || post.providerId) {
        throw problem(409, 'Only unsent Relay posts can be edited.');
      }
      const text = String(input.text || '').trim();
      if (!text || Array.from(text).length > 2000) throw problem(400, 'Use between 1 and 2000 characters.');
      Object.assign(post, { text, edited: true });
      if (input.queue === true) {
        const article = await this.store.get('article', workspace, post.articleId);
        const site = await this.store.get('site', workspace, siteId);
        const fingerprint = await this.relay.fingerprint(workspace, post.relayAccountId);
        if (article?.status !== 'published' || post.revision !== article.revision || !this.destinationEnabled(site, post) || !fingerprint) {
          throw problem(409, 'Publish the current article and enable its Relay destination first.');
        }
        if (await this.hasLegacySubmission(workspace, post.articleId, post.platform)) {
          throw problem(409, 'This article already has a submission through the previous integration.');
        }
        Object.assign(post, { status: 'queued', nextAt: time(), error: null, attempts: 0, profileFingerprint: fingerprint });
      }
      await this.save(workspace, post);
    }, workspace);
  }

  async run() {
    if (!this.store.workerActive) return;
    // A stopped worker may have sent a request before it saved the response.
    // Quarantine stale sends instead of risking a second public post.
    const rows = await this.store.query("SELECT workspace_id,payload FROM social_posts WHERE status IN ('queued','pending','sending') AND next_at<=? ORDER BY next_at,id LIMIT 3", [time()]);
    for (const row of rows) {
      if (!this.store.workerActive) break;
      await this.process(row.workspace_id, parse(row.payload));
    }
  }

  async recordRelayResult(post, result, update) {
    const submissionId = typeof result?.id === 'string' ? result.id : post.relaySubmissionId;
    if (!submissionId) throw new Error('Relay returned no submission ID.');
    const detail = Array.isArray(result?.results)
      ? result.results.find(item => item?.accountId === post.relayAccountId && item.provider === post.platform) : null;
    const relayStatus = detail?.status || post.relayStatus || 'uncertain';
    const fields = { providerId: submissionId, relaySubmissionId: submissionId, relayStatus };
    if (typeof detail?.id === 'string' && detail.id) {
      fields.externalPostId = detail.id;
      fields.postUrl = relayPostUrl(post.platform, detail);
    }
    if (relayStatus === 'published' && fields.externalPostId) return update('published', { ...fields, error: null });
    if (relayStatus === 'failed') return update('needs_attention', { ...fields, error: 'Relay reported a publishing failure. See Relay History for details.' });
    if (relayStatus === 'draft_submitted') return update('relay_draft', { ...fields, error: 'Relay submitted this as a draft.' });
    const checks = (post.relayChecks || 0) + Number(post.status === 'pending');
    return update(checks < 6 ? 'pending' : 'uncertain', {
      ...fields, relayChecks: checks, nextAt: after(5 * 60000),
      error: checks < 6 ? 'Waiting for Relay to confirm publication.' : 'Relay could not confirm publication. Check Relay History.',
    });
  }

  async process(workspace, candidate) {
    const post = await this.store.transaction(async () => {
      const [row] = await this.store.query('SELECT payload FROM social_posts WHERE workspace_id=? AND id=?', [workspace, candidate.id]);
      const current = row && parse(row.payload);
      if (!current || current.status !== candidate.status || current.nextAt !== candidate.nextAt) return null;
      if (current.status === 'sending') {
        if (!current.relayArguments) {
          await this.save(workspace, { ...current, status: 'uncertain', error: 'A previous send was interrupted. Check the social platform history.' });
          return null;
        }
        if (current.relaySends >= 4) {
          await this.save(workspace, { ...current, status: 'uncertain', error: 'Relay did not confirm receipt. Check Relay History.' });
          return null;
        }
        current.status = 'queued';
        current.nextAt = time();
        await this.save(workspace, current);
      }
      return current;
    }, workspace);
    if (!post) return;
    let submitted = post.status === 'pending';
    let expectedStatus = post.status;
    let expectedAt = post.nextAt;
    let relayArguments = post.relayArguments;
    const update = async (status, fields = {}) => {
      const next = { ...post, ...(relayArguments ? { relayArguments } : {}), ...fields, status };
      const result = await this.store.query('UPDATE social_posts SET status=?,next_at=?,payload=? WHERE workspace_id=? AND id=? AND status=? AND next_at=?',
        [status, next.nextAt, JSON.stringify(next), workspace, post.id, expectedStatus, expectedAt]);
      if (!result.affectedRows) return false;
      expectedStatus = status;
      expectedAt = next.nextAt;
      return true;
    };
    try {
      if (!post.relayAccountId) return await update(submitted ? 'uncertain' : 'cancelled', {
        error: submitted ? 'Check the original provider for the outcome.' : 'Direct publishing has been retired.',
      });
      const site = await this.store.get('site', workspace, post.siteId);
      const fingerprint = await this.relay.fingerprint(workspace, post.relayAccountId);
      if (post.relaySubmissionId && post.status === 'pending') {
        if (!fingerprint || post.profileFingerprint !== fingerprint) {
          return await update('uncertain', { error: 'The Relay connection changed. Check Relay History.' });
        }
        let result;
        try { result = await this.relay.findPost(workspace, post.relaySubmissionId, post.relayAccountId, fingerprint); }
        catch { /* Keep the recorded submission and check History again on the next pass. */ }
        return await this.recordRelayResult(post, result, update);
      }
      const article = await this.store.get('article', workspace, post.articleId);
      if (submitted) return await update('uncertain', { error: 'Check the original provider’s post history.' });
      if (article?.status !== 'published' || article.revision !== post.revision || !this.destinationEnabled(site, post)) {
        return relayArguments
          ? await update('uncertain', { error: 'This Relay post changed after submission. Check Relay History.' })
          : await update('cancelled', { error: 'The article or destination is no longer enabled for this post.' });
      }
      if (!fingerprint || post.profileFingerprint !== fingerprint) {
        return await update(relayArguments ? 'uncertain' : 'needs_attention', { error: 'The social account connection changed or expired. Review the post before sending.' });
      }
      let live = false;
      try {
        const page = await this.fetch(post.articleUrl, new URL(site.url).origin, { timeout: 6000, maxBytes: 1048576 });
        if (page.status === 200 && /html/.test(page.type)) {
          const html = load(page.body);
          const title = plain(post.title).toLowerCase();
          live = html('h1').toArray().some(element => plain(html(element).text()).toLowerCase() === title);
        }
      } catch { /* The receiving website may still be deploying the article. */ }
      if (!live) {
        const attempts = post.attempts + 1;
        return await update(attempts < 12 ? 'queued' : 'needs_attention', { attempts, nextAt: after(5 * 60000), error: 'Waiting for the article URL to return a page with the article title as its main heading.' });
      }
      if (!this.store.workerActive) return;
      const claimed = await this.store.transaction(async () => {
        const [row] = await this.store.query('SELECT payload FROM social_posts WHERE workspace_id=? AND id=?', [workspace, post.id]);
        const latest = row && parse(row.payload);
        const activeSite = await this.store.get('site', workspace, post.siteId);
        const activeArticle = await this.store.get('article', workspace, post.articleId);
        if (!latest || latest.status !== 'queued' || latest.nextAt !== post.nextAt || !this.destinationEnabled(activeSite, post) || activeArticle?.status !== 'published' || activeArticle.revision !== post.revision) return false;
        if (await this.relay.fingerprint(workspace, post.relayAccountId) !== fingerprint) return false;
        if (await this.hasLegacySubmission(workspace, post.articleId, post.platform)) {
          await update('needs_attention', { error: 'This article already has a submission through the previous integration.' });
          return false;
        }
        if (!relayArguments) {
          relayArguments = {
            targets: [post.relayAccountId],
            text: post.text.includes(post.articleUrl) ? post.text : post.text + '\n\n' + post.articleUrl,
            idempotencyKey: `autoblog:${post.siteId}:${post.id}`,
          };
        }
        return update('sending', { nextAt: after(120000), error: null, ...(relayArguments ? { relaySends: (post.relaySends || 0) + 1 } : {}) });
      }, workspace);
      if (!claimed) return;
      if (!this.store.workerActive) return await update('queued', { nextAt: time() });
      submitted = true;
      return await this.recordRelayResult(post, await this.relay.publish(workspace, relayArguments, fingerprint), update);
    } catch (error) {
      if (relayArguments && submitted) {
        if (error.relayCredentialChanged) {
          return await update(post.relayArguments ? 'uncertain' : 'needs_attention', {
            relayArguments: post.relayArguments, error: error.message,
          });
        }
        if (error.relayRejected) return await update('needs_attention', { relayStatus: 'rejected', error: error.message });
        const relaySends = (post.relaySends || 0) + 1;
        return await update(relaySends < 4 ? 'queued' : 'uncertain', {
          relaySends, nextAt: after(5 * 60000),
          error: relaySends < 4 ? 'Relay did not confirm receipt. Retrying the same submission.' : 'Relay did not confirm receipt. Check Relay History before sending again.',
        });
      }
      throw error;
    }
  }
}
