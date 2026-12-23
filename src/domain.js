import { generationFailure, recordedFailure } from './generation-failure.js';
import { automaticRelease } from './daily-news.js';
import { Newsroom, validateNews } from './news.js';
import { dailyPlan, localClock, dayOffset, defaultTimes } from './daily.js';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { normalizeArticle, validateArticle, httpUrl, emptyArticle, renderArticle, citedReferenceNumbers } from './content.js';
import { WebsiteKnowledge } from './website-knowledge.js';
import { isTaaweel, taaweelPublic, linkingPlan, similarTitle } from './taaweel.js';
import { timedOperation } from './timing.js';
import { SocialPublishing } from './social.js';
import { crawlUrl } from './website-fetch.js';
import { suggestWebsiteSettings } from './website-index.js';

export class AppError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const hash = value => createHash('sha256').update(value).digest('hex');
const requireValue = (condition, message, status = 400) => { if (!condition) throw new AppError(status, message); };
const now = () => new Date().toISOString();
const int = (v, min, max, name) => { requireValue(Number.isInteger(v) && v >= min && v <= max, `${name} must be between ${min} and ${max}.`); return v; };
const money = (v, name) => { requireValue(Number.isFinite(v) && v >= 0 && v <= 100000, `${name} must be a non-negative USD amount.`); return Math.round(v * 100); };
function validationSite(site, article) {
  if (!isTaaweel(site.url) || !article.contextLinks) return site;
  const links=new Map(site.approvedLinks.map(link=>[link.url,link]));
  for (const link of article.contextLinks) {
    const approved=links.get(link.url);
    links.set(link.url,{...approved,...link,title:approved?.title || link.title});
  }
  return {...site,approvedLinks:[...links.values()]};
}
function reviewArticle(article,site) {
  if (article.news) return validateNews(article.content,article.news);
  return validateArticle(article.content,validationSite(site,article));
}
export class Domain {
  constructor(store, provider, imageProvider = { configured: {}, defaults: {}, ready: () => false }) { this.store = store; this.provider = provider; this.imageProvider = imageProvider; this.running = new Set(); this.knowledge = new WebsiteKnowledge(store); this.social = new SocialPublishing(store); this.news = new Newsroom(this); }
  async need(kind, workspace, id) { const value = (await this.store.get(kind, workspace, id)); requireValue(value, 'Not found.', 404); return value; }
  safeSite(site) { const { apiKeyHash, newsroom, facebookConnection, facebookApp, linkedinConnection, linkedinApp, ...safe } = site; return { ...safe, hasApiKey: !!apiKeyHash }; }
  async saveSite(workspace, input, id) {
    return (await this.store.transaction(async () => {
      const previous = id ? (await this.need('site', workspace, id)) : {};
      const url = httpUrl(input.url);
      requireValue(typeof input.name === 'string' && input.name.trim().length > 1 && input.name.length <= 100, 'Enter a website name (2–100 characters).');
      requireValue(url, 'Enter a valid website URL.');
      try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }).format(); } catch { throw new AppError(400, 'Choose a valid IANA timezone.'); }
      requireValue(typeof input.timezone === 'string' && input.timezone.length > 0, 'Timezone is required.');
      const approvedLinks = (Array.isArray(input.approvedLinks) ? input.approvedLinks : []).slice(0, 30).map(l => {
        const link = httpUrl(l.url); requireValue(link && new URL(link).origin === new URL(url).origin, 'Approved links must belong to this website’s origin.');
        return { title: String(l.title || '').slice(0, 200), url: link, service: l.service === true };
      });
      const imageProvider = ['none', 'gemini', 'openai'].includes(input.imageProvider) ? input.imageProvider : (previous.imageGeneration?.provider || 'none');
      const imageModel = String(input.imageModel || previous.imageGeneration?.model || this.imageProvider.defaults?.[imageProvider] || '').trim().slice(0, 150);
      requireValue(!imageModel || /^[a-zA-Z0-9._:-]{3,150}$/.test(imageModel), 'Choose a valid image model ID.');
      const imageQuality = ['low', 'medium', 'high'].includes(input.imageQuality) ? input.imageQuality : (previous.imageGeneration?.quality || 'low');
      const inlineImageCount = int(Number(input.inlineImageCount ?? previous.imageGeneration?.inlineImageCount ?? 2), 0, 4, 'Inline image count');
      const imageStyle = String(input.imageStyle ?? previous.imageGeneration?.style ?? '').trim().slice(0, 2000);
      const site = { ...previous, id: id || randomUUID(), name: input.name.trim(), url, timezone: input.timezone,
        monthlyVolume: int(input.monthlyVolume, 1, 10000, 'Monthly article target'), reviewCapacity: int(input.reviewCapacity, 1, 1000, 'Review capacity'),
        monthlyBudgetCents: money(input.monthlyBudget, 'Monthly budget'), jobBudgetCents: money(input.jobBudget, 'Job allowance'),
        brandVoice: String(input.brandVoice || '').slice(0, 3000), audience: String(input.audience || '').slice(0, 2000),
        approvedLinks, editorialReviewed: input.editorialReviewed === true || previous.editorialReviewed === true,
        publicationPaused: input.publicationPaused === true, generationPaused: input.generationPaused === true,
        imageGeneration: { provider: imageProvider, model: imageModel, quality: imageQuality, inlineImageCount, style: imageStyle, autoGenerate: imageProvider !== 'none' && (input.autoGenerateImages === undefined ? previous.imageGeneration?.autoGenerate === true : input.autoGenerateImages === true) },
        createdAt: previous.createdAt || now() };
      requireValue(site.jobBudgetCents <= site.monthlyBudgetCents, 'Job allowance cannot exceed the monthly budget.');
      (await this.store.put('site', workspace, site.id, site)); (await this.store.audit(workspace, site.id, id ? 'website.updated' : 'website.created', site.id));
      if (!id || previous.url !== url) await this.knowledge.queue(workspace, site);
      return this.safeSite(site);
    }, workspace));
  }
  async websiteSettingsSuggestions(value) {
    const url = crawlUrl(value);
    requireValue(url, 'Enter a public HTTP or HTTPS website URL.');
    try {
      const page = await this.knowledge.fetch(url, new URL(url).origin, { timeout: 7000, maxBytes: 1048576 });
      if (page.status === 200 && /(?:text\/html|application\/xhtml\+xml)/i.test(page.type)) {
        return suggestWebsiteSettings(page.body, page.url || url);
      }
    } catch { /* External errors can contain host and connection details. */ }
    throw new AppError(422, 'Could not read the website. Check the public URL or fill in these fields manually.');
  }
  async syncWebsites(log = console.log) {
    try { await this.news.monitor(); } catch { log('[news] Feed scan failed.'); }
    try { await this.knowledge.runBatch(log); } catch { log('[knowledge] Index maintenance failed.'); }
  }
  async queueWebsiteSync(workspace, id) {
    return this.store.transaction(async () => this.knowledge.queue(workspace, await this.need('site', workspace, id)), workspace);
  }
  async configureAutomation(workspace, id, input) {
    return this.store.transaction(async () => {
      const site = await this.need('site', workspace, id);
      requireValue(['review', 'automatic'].includes(input.mode), 'Choose a publishing mode.');
      requireValue(typeof input.enabled === 'boolean', 'Choose start or pause.');
      const themes = [...new Set((Array.isArray(input.themes) ? input.themes : []).map(t => String(t).trim()).filter(Boolean))];
      requireValue(themes.length <= 30 && themes.every(t => t.length >= 3 && t.length <= 120), 'Use up to 30 themes, each 3–120 characters.');
      const jobs = await this.store.list('job', workspace, id);
      let daily = site.automation?.daily || null;
      if (input.daily !== undefined && input.enabled) {
        if (input.daily === null) daily = null;
        else {
          const times = input.daily?.times;
          requireValue(Array.isArray(times) && times.length === 3 && new Set(times).size === 3 &&
            times.every(t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)), 'Choose three distinct daily times.');
          const sorted = [...times].sort();
          const minutes = sorted.map(t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)));
          requireValue(minutes.every((m, i) => (minutes[(i + 1) % 3] - m + 1440) % 1440 >= 60), 'Leave at least one hour between publication times.');
          const same = site.automation?.enabled && daily?.times.join() === sorted.join();
          daily = { times: sorted, recover: input.daily.recover === true,
            start: same ? daily.start : localClock(site.timezone)(new Date()) };
        }
      }
      site.automation = { ...site.automation, daily, enabled: input.enabled, mode: input.mode, themes,
        acknowledgedFailures: jobs.filter(j => j.status === 'failed').map(j => j.id),
        message: input.enabled ? 'Starting: checking website setup…' : 'Paused. Any paid call already running may finish.', updatedAt: now() };
      await this.store.put('site', workspace, id, site);
      await this.store.audit(workspace, id, input.enabled ? 'automation.started' : 'automation.paused', id);
      return this.safeSite(site);
    }, workspace);
  }
  async prepareAutomaticSite(workspace, site) {
    if (isTaaweel(site.url) || site.editorialReviewed || (site.approvedLinks.length >= 3 && site.approvedLinks.some(link => link.service))) return site;
    const origin = new URL(site.url).origin;
    const candidates = [
      ...site.approvedLinks.map(link => ({ ...link, service: link.service || /\/(services?|solutions?|products?)(?:\/|$)/i.test(new URL(link.url).pathname) })),
      { title: `${site.name} home`, url: `${origin}/`, service: false },
      { title: `${site.name} services`, url: `${origin}/#services`, service: true },
      { title: `Contact ${site.name}`, url: `${origin}/#contact`, service: false }
    ];
    site.approvedLinks = [...new Map(candidates.map(link => [link.url, link])).values()].slice(0, 5);
    await this.store.put('site', workspace, site.id, site);
    return site;
  }
  async automate(at = new Date(), options = {}) {
    for (const { workspace, value: candidate } of await this.store.all('site')) {
      if (options.workspace && options.workspace !== workspace) continue;
      if (options.siteId && options.siteId !== candidate.id) continue;
      if (!candidate.automation?.enabled) continue;
      const result = await this.store.transaction(async () => {
        let site = await this.need('site', workspace, candidate.id), config = site.automation;
        if (!config?.enabled) return;
        let message, job, blocked, acknowledgedFailures = false;
        let initialized = false;
        if (config.daily === undefined && site.id === 'ace51f3f-55a2-4323-ae4c-249f425c56f8' &&
            isTaaweel(site.url) && site.monthlyVolume === 90 && config.mode === 'automatic') {
          const today = localClock(site.timezone)(at).slice(0, 10);
          config.daily = { times: defaultTimes, recover: true, start: dayOffset(today, -1) + 'T00:00' };
          await this.store.audit(workspace, site.id, 'automation.daily_enabled', site.id);
          initialized = true;
        }
        try {
          requireValue(!site.publicationPaused && !site.generationPaused, 'Website generation or publication is paused.', 409);
          if (config.mode === 'automatic') site = await this.prepareAutomaticSite(workspace, site);
          const articles = (await this.store.list('article', workspace, site.id)).filter(a=>!a.news);
          const jobs = (await this.store.list('job', workspace, site.id)).filter(j=>!j.news);
          const failures = jobs.filter(job => job.status === 'failed' && !job.rewriteId && !config.acknowledgedFailures?.includes(job.id));
          if (options.force && failures.length) {
            config.acknowledgedFailures = [...(config.acknowledgedFailures || []), ...failures.map(job => job.id)];
            await this.store.audit(workspace, site.id, 'generation.failures_acknowledged', site.id);
            acknowledgedFailures = true;
          }
          // Interval mode still waits for acknowledgement. Daily slots bound replacement work.
          requireValue(config.daily || options.force || !failures.length, 'A job failed. Inspect Activity, fix the issue, then click Resume.', 409);
          const plan = config.daily && dailyPlan(site, articles, jobs, at);
          let slot = plan?.slot;
          let scheduledDaily = false;
          // Only human-approved articles or drafts produced by this automation can advance.
          const ready = articles.filter(a => a.status === 'approved' ||
            (config.mode === 'automatic' && a.status === 'draft' && a.automationGenerated && a.revision === 1));
          for (const article of ready) {
            if (plan) {
              const key = article.dailySlot || slot;
              if (!key || key > plan.current) continue;
              if (articles.some(a => a.status === 'published' && at - Date.parse(a.publishedAt) < 3600000)) continue;
            }
            const report = reviewArticle(article,site);
            if (!report.valid || report.score < 85) continue;
            const automatic = article.status === 'draft';
            if (automatic) {
              const sources = new Set(article.research?.sources?.map(s => s.url));
              if (sources.size < 2 || article.content.references.some(r => !sources.has(r.url))) continue;
              article.automaticRevision = article.revision;
              article.approvalMethod = 'automated-checks';
            } else if (article.approvedRevision !== article.revision) continue;
            article.status = 'scheduled';
            if (plan) {
              scheduledDaily = true;
              article.dailySlot ||= slot;
              if (article.dailySlot === slot) slot = null;
            }
            article.scheduledAt = plan ? at.toISOString() : new Date(at.getTime() + 1000 + articles.indexOf(article) * 1000).toISOString();
            article.automationScheduled = true;
            await this.store.put('article', workspace, site.id, article);
            await this.store.audit(workspace, site.id, automatic ? 'article.automatically_scheduled' : 'article.auto_scheduled_after_review', article.id);
            if (plan) break;
          }
          requireValue(this.provider?.ready, 'Add GEMINI_API_KEY and enable generation in .env, then restart the server.', 503);
          requireValue(options.force || !jobs.some(j => ['queued', 'running'].includes(j.status)), 'Research and writing are in progress.', 409);
          if (plan && !options.force) {
            requireValue(!scheduledDaily, 'Article ready for publication.', 409);
            requireValue(slot, plan.next ? 'Next available slot · ' + plan.next.replace('T', ' ') + ' ' + site.timezone : 'Daily slots accounted for.', 409);
          }
          requireValue(plan || options.force || !config.nextRunAt || new Date(config.nextRunAt) <= at, `Next article: ${config.nextRunAt}`, 409);
          const legacy = slot && jobs.find(j => j.dailySlot === slot && j.status === 'failed' && !j.rewriteId && recordedFailure(j)?.retryable);
          let topic = legacy ? await this.need('topic', workspace, legacy.topicId) : (await this.store.list('topic', workspace, site.id)).filter(t => !t.news && t.status === 'queued' && !t.articleId)
            .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt))[0];
          if (!topic) {
            const existing = await this.store.list('topic', workspace, site.id);
            const articleTitles = articles.map(article => article.content?.title).filter(Boolean);
            topic = await this.createTopic(workspace, site.id, {
              title: `Website discovery ${at.toISOString()} · ${randomUUID().slice(0, 8)}`,
              brief: `Inspect ${site.url}, choose a useful non-duplicate audience question, then research it with Google.`,
              group: 'Automatic discovery'
            });
            Object.assign(topic, { autoDiscover: true, themes: config.themes || [], existingTitles: [...existing.map(item => item.title), ...articleTitles] });
            await this.store.put('topic', workspace, site.id, topic);
          }
          job = await this.startGeneration(workspace, topic.id);
          job.automationGenerated = true;
          if (slot) job.dailySlot = slot;
          if (legacy) {
            job.rewriteOf = legacy.id;
            if (!topic.autoDiscover || topic.discoveredAt) job.fixedTitle = topic.title;
            else job.research = null;
          }
          await this.store.put('job', workspace, site.id, job);
          // Daily pacing uses local calendar slots rather than elapsed time.
          config.nextRunAt = plan ? null : new Date(at.getTime() + 30 * 86400000 / site.monthlyVolume).toISOString();
          message = 'Website analysis and Google research queued → topic selection → writing → checks → ' + (config.mode === 'automatic' ? 'automatic publication.' : 'your approval → automatic publication.');
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          message = error.message;
          blocked = error;
        }
        if (initialized || job || acknowledgedFailures || config.message !== message) {
          config.message = message; config.updatedAt = now();
          await this.store.put('site', workspace, site.id, site);
        }
        return { site: this.safeSite(site), jobId: job?.id, blocked };
      }, workspace);
      if (options.force) return result;
    }
  }
  async runAutomationNow(workspace, id, at = new Date()) {
    const site = await this.need('site', workspace, id);
    requireValue(site.automation?.enabled, 'Start automation before using Run now.', 409);
    const result = await this.automate(at, { workspace, siteId: id, force: true });
    requireValue(result, 'Start automation before using Run now.', 409);
    if (result.blocked) throw result.blocked;
    return { site: result.site, jobId: result.jobId };
  }
  async rotateKey(workspace, id) {
    const key = `ab_read_${randomBytes(32).toString('hex')}`;
    (await this.store.transaction(async () => { const site = (await this.need('site', workspace, id)); site.apiKeyHash = hash(key); (await this.store.put('site', workspace, id, site)); (await this.store.audit(workspace, id, 'delivery_key.rotated', id)); }, workspace));
    return { key, siteId: id };
  }
  async createTopic(workspace, siteId, input) {
    (await this.need('site', workspace, siteId));
    requireValue(typeof input.title === 'string' && input.title.trim().length >= 5 && input.title.length <= 200, 'Topic title must contain 5–200 characters.');
    const normalized = input.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return (await this.store.transaction(async () => {
      requireValue(!(await this.store.list('topic', workspace, siteId)).some(t => t.normalized === normalized), 'This topic already exists for this website.', 409);
      const topic = { id: randomUUID(), siteId, title: input.title.trim(), normalized, brief: String(input.brief || '').slice(0, 5000), group: String(input.group || 'General').slice(0, 100), priority: int(input.priority ?? 2, 1, 3, 'Priority'), status: 'queued', createdAt: now() };
      (await this.store.put('topic', workspace, siteId, topic)); (await this.store.audit(workspace, siteId, 'topic.created', topic.id)); return topic;
    }, workspace));
  }
  async createDraft(workspace, topicId) {
    return (await this.store.transaction(async () => {
      const topic = (await this.need('topic', workspace, topicId));
      requireValue(!topic.news, 'Use the newsroom to prepare a news draft.');
      requireValue(topic.status !== 'generating', 'Generation is still running.', 409);
      if (topic.articleId) return (await this.need('article', workspace, topic.articleId));
      const article = { id: randomUUID(), topicId, siteId: topic.siteId, status: 'draft', revision: 1, approvedRevision: null, scheduledAt: null, createdAt: now(), content: emptyArticle(topic.title), research: null };
      (await this.store.put('article', workspace, topic.siteId, article));
      (await this.store.put('topic', workspace, topic.siteId, { ...topic, articleId: article.id, status: 'review' }));
      (await this.store.audit(workspace, topic.siteId, 'draft.created', article.id)); return article;
    }, workspace));
  }
  async saveArticle(workspace, id, input) {
    return (await this.store.transaction(async () => {
      const article = (await this.need('article', workspace, id));
      requireValue(article.revision === input.revision, 'This article changed. Reload before saving.', 409);
      requireValue(article.status !== 'published', 'Unpublish before editing a live article.', 409);
      const content = normalizeArticle(input.content || {});
      if (article.news) {
        content.category='News';
        content.author='Taaweel editorial team · AI-assisted';
        content.callToAction=article.content.callToAction;
        content.references=article.content.references;
        if (article.news.correctionRequired && String(input.correction||'').trim().length>=10) {
          article.news.corrections.push({date:now(),note:String(input.correction).trim().slice(0,800)});
          article.news.correctionRequired=false;
        }
      }
      requireValue(!(await this.store.list('article', workspace, article.siteId)).some(a => a.id !== id && a.content.slug && a.content.slug === content.slug), 'Another article already uses this slug.', 409);
      Object.assign(article, { content, revision: article.revision + 1, approvedRevision: null, reviewedBy: null, automaticRevision: null, approvalMethod: null, automationGenerated: false, status: 'draft', scheduledAt: null, rejectionReason: null, updatedAt: now() });
      (await this.store.put('article', workspace, article.siteId, article)); (await this.store.audit(workspace, article.siteId, 'draft.updated', id));
      await this.social.prepare(workspace, await this.need('site', workspace, article.siteId), article);
      return (await this.articleDetail(workspace, id));
    }, workspace));
  }
  async articleDetail(workspace, id) {
    const article = (await this.need('article', workspace, id)), site = (await this.need('site', workspace, article.siteId));
    const content = normalizeArticle(article.content);
    return { ...article, content, validation: reviewArticle(article,site), html: renderArticle(content,article.news) };
  }
  imagePrompt(content, site, target, index, supplied = '', taaweelCover = false) {
    const section = target === 'section' ? content.sections[index] : null;
    const subject = section ? `${content.title}: ${section.heading}` : content.title;
    const planned = supplied || section?.image?.prompt || (target === 'cover' ? content.coverImage?.prompt : '');
    const context = section
      ? [section.heading, ...section.paragraphs.slice(0, 2), ...section.bullets.slice(0, 5)].join(' ')
      : [content.title, content.excerpt, content.directAnswer].join(' ');
    const visualSystem = site.imageGeneration?.style || 'Premium editorial technology illustration. Clean vector forms with subtle dimensional depth, an off-white or softly tinted background, deep charcoal or navy structure, one restrained accent color, generous whitespace, crisp edges, and high contrast.';
    const role = taaweelCover
      ? 'Create square, text-free artwork for the illustration panel of a Taaweel article cover. Center the focal point with breathing room on every edge. Use warm paper #FAF8F3, parchment #F1ECDD, dark brown #3A2E20, muted brown #66573F, and leaf green #4F8A1C with restrained #6AA629 highlights. Use subtle paper grain and fine rules. AutoBlog Studio adds the headline in a separate column. The artwork must contain no title, lettering, or made-up Arabic.'
      : target === 'cover'
      ? 'Create a landscape 16:9 cover image with one strong focal idea. It must remain clear as a small blog thumbnail. Use a concrete visual metaphor and leave calm negative space. Do not put the article title in the image.'
      : 'Create a landscape 3:2 explanatory visual for this section. Prefer a simple process diagram, decision map, comparison, checklist, or concrete conceptual illustration when that helps the reader. If labels are essential, use no more than five short labels and spell them exactly.';
    const request = String(planned || `Create an original editorial visual for: ${subject}`).slice(0, 3000);
    return `${request}\n\nARTICLE CONTEXT\n${context.slice(0, 2400)}\n\nVISUAL ROLE\n${role}\n\nCONSISTENT WEBSITE VISUAL SYSTEM\nWebsite: ${site.name}. Audience: ${site.audience}. Editorial voice: ${site.brandVoice}. Art direction: ${visualSystem}\n\nQUALITY RULES\nMake every visible element explain the subject. Keep the composition uncluttered and publication-ready. Use a consistent palette and visual language across the article. Create original artwork; do not imitate another publisher or living artist. Avoid generic robot heads, glowing brains, handshakes, random circuit boards, stock-photo people, decorative filler, logos, watermarks, fake product interfaces, fabricated screenshots, fake statistics, and unsupported claims. Avoid text unless the explanatory format requires the short labels specified above.`;
  }
  imageSectionIndexes(content, limit) {
    return content.sections.map((section, index) => {
      const heading = section.heading.toLowerCase(), prompt = String(section.image?.prompt || '').toLowerCase();
      let score = 0;
      if (/(how|process|workflow|architecture|lifecycle|steps?|choose|decision|compar|framework|model|types?|checklist|roadmap|sequence)/.test(heading)) score += 4;
      if (/(diagram|flow|decision|compar|timeline|checklist|architecture|map|sequence|stages?)/.test(prompt)) score += 3;
      if (section.bullets.length >= 3) score += 2;
      if (section.paragraphs.length >= 2) score += 1;
      return { index, score };
    }).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, limit).map(item => item.index).sort((a, b) => a - b);
  }
  async createImage(content, site, target, index, suppliedPrompt = '') {
    const settings = site.imageGeneration || {};
    requireValue(['gemini', 'openai'].includes(settings.provider), 'Choose Gemini or OpenAI in Website settings before generating images.');
    requireValue(this.imageProvider.ready(settings.provider), `${settings.provider === 'openai' ? 'OpenAI' : 'Gemini'} image generation is not configured on this server.`, 503);
    const newsroomCover = target === 'cover' && content.searchIntent === 'news analysis';
    const taaweelCover = target === 'cover' && !newsroomCover && isTaaweel(site.url);
    const direction = newsroomCover ? suppliedPrompt + " Create an original editorial still life using objects relevant to the verified story. No reenactment of the reported event, identifiable people, lettering or headlines." : suppliedPrompt;
    const prompt = this.imagePrompt(content, site, target, index, direction, taaweelCover);
    const aspectRatio = taaweelCover ? '1:1' : target === 'cover' ? '16:9' : '3:2';
    const generated = await this.imageProvider.generate({
      provider: settings.provider, model: settings.model, quality: settings.quality, aspectRatio, prompt,
      ...(taaweelCover && { taaweelCoverTitle: content.title })
    });
    const planned = target === 'cover' ? content.coverImage : content.sections[index].image;
    const alt = planned?.alt || (target === 'cover' ? `Cover illustration for ${content.title}` : `Illustration for ${content.sections[index].heading}`);
    return { image: { url: generated.url, alt, caption: newsroomCover ? 'AI-generated editorial illustration.' : planned?.caption || '', prompt, provider: settings.provider, model: settings.model, generatedAt: now() }, usage: generated.usage };
  }
  async generateArticleImage(workspace, id, input) {
    const article = await this.need('article', workspace, id), site = await this.need('site', workspace, article.siteId);
    requireValue(article.status !== 'published', 'Unpublish before changing images on a live article.', 409);
    requireValue(article.revision === input.revision, 'This article changed. Reload before generating an image.', 409);
    const target = input.target === 'section' ? 'section' : 'cover';
    const index = target === 'section' ? int(Number(input.sectionIndex), 0, Math.max(0, article.content.sections.length - 1), 'Section index') : 0;
    const generated = await this.createImage(article.content, site, target, index, String(input.prompt || ''));
    return this.store.transaction(async () => {
      const current = await this.need('article', workspace, id);
      requireValue(current.revision === input.revision, 'This article changed while the image was generated. Reload before trying again.', 409);
      if (target === 'cover') current.content.coverImage = generated.image; else current.content.sections[index].image = generated.image;
      Object.assign(current, { revision: current.revision + 1, approvedRevision: null, reviewedBy: null, automaticRevision: null, approvalMethod: null, automationGenerated: false, status: 'draft', scheduledAt: null, updatedAt: now() });
      await this.store.put('article', workspace, current.siteId, current); await this.store.audit(workspace, current.siteId, 'article.image_generated', id);
      await this.social.prepare(workspace, await this.need('site', workspace, current.siteId), current);
      return this.articleDetail(workspace, id);
    }, workspace);
  }
  async transition(workspace, id, action, input, actor) {
    return (await this.store.transaction(async () => {
      const article = (await this.need('article', workspace, id)), site = (await this.need('site', workspace, article.siteId));
      requireValue(article.revision === input.revision, 'Article changed; reload and review the current revision.', 409);
      if (action === 'approve') {
        requireValue(['draft', 'rejected'].includes(article.status), 'Only a draft can be approved.', 409);
        const report = reviewArticle(article,site);
        requireValue(report.valid && report.score >= 85, report.errors.join(' ') || 'Quality score is below 85.');
        if (article.news) {
          requireValue(input.newsReviewed===true && actor, 'Confirm source independence, religious references, uncertainties and all three perspectives.');
          article.news.reviewedRevision=article.revision;
        }
        requireValue(input.evidenceReviewed === true, 'Confirm you reviewed factual claims against their sources.');
        Object.assign(article, { status: 'approved', approvedRevision: article.revision, reviewedBy: actor, reviewedAt: now(), rejectionReason: null });
      } else if (action === 'reject') {
        requireValue(article.status !== 'published', 'Unpublish before rejecting a live article.', 409);
        requireValue(typeof input.reason === 'string' && input.reason.trim().length >= 5, 'Provide a rejection reason.');
        Object.assign(article, { status: 'rejected', approvedRevision: null, scheduledAt: null, rejectionReason: input.reason.slice(0, 2000) });
      } else if (action === 'schedule') {
        requireValue(['approved', 'scheduled'].includes(article.status) && article.approvedRevision === article.revision, 'Approve the current revision first.', 409);
        const time = new Date(input.scheduledAt);
        requireValue(Number.isFinite(time.getTime()) && time.getTime() > Date.now(), 'Schedule a valid time in the future.');
        const scheduledAt = time.toISOString();
        requireValue(!(await this.store.list('article', workspace, article.siteId)).some(a => a.id !== id && a.status === 'scheduled' && a.scheduledAt === scheduledAt), 'This website already has an article in that slot.', 409);
        Object.assign(article, { status: 'scheduled', scheduledAt });
      } else if (action === 'publish') {
        requireValue(!site.publicationPaused, 'Publication is paused for this website.', 409);
        requireValue(['approved', 'scheduled'].includes(article.status) && article.approvedRevision === article.revision, 'Approve the current revision first.', 409);
        const report = reviewArticle(article,site);
        requireValue(report.valid && report.score >= 85, report.errors.join(' ') || 'Quality score is below 85.');
        Object.assign(article, { status: 'published', publishedAt: now(), scheduledAt: null });
      } else if (action === 'unpublish') {
        requireValue(article.status === 'published', 'Article is not published.', 409);
        if (article.news) article.news.correctionRequired=true;
        Object.assign(article, { status: 'draft', approvedRevision: null, automaticRevision: null, automationGenerated: false, scheduledAt: null, publishedAt: null });
      } else throw new AppError(400, 'Unknown action.');
      await this.store.put('article', workspace, article.siteId, article);
      if (action === 'publish') await this.social.prepare(workspace, site, article, true);
      if (action === 'unpublish') await this.social.cancelQueued(workspace, article.id);
      await this.store.audit(workspace, article.siteId, `article.${action}`, id);
      return article;
    }, workspace));
  }
  async publishDue(at = new Date(), automaticNewsOnly = false) {
    await this.news.scheduleApproved(at, automaticNewsOnly);
    let count = 0;
    for (const { workspace, value: candidate } of await this.store.dueArticles(at.toISOString())) {
      if (automaticNewsOnly && !candidate.news?.day) continue;
      count += await this.store.transaction(async () => {
        const article = await this.need('article', workspace, candidate.id);
        if (article.status !== 'scheduled' || !article.scheduledAt || new Date(article.scheduledAt) > at) return 0;
        const site = await this.need('site', workspace, article.siteId);
        const validation = reviewArticle(article,site);
        const dailyNews = article.news && automaticRelease(article,site,at);
        if (automaticNewsOnly && !dailyNews) return 0;
        if (article.news && !dailyNews && (!article.reviewedBy || article.news.reviewedRevision!==article.revision || article.approvedRevision!==article.revision)) return 0;
        if (site.publicationPaused || !(dailyNews || article.approvedRevision === article.revision || (site.automation?.enabled && site.automation.mode === 'automatic' && article.automaticRevision === article.revision)) || (article.automationScheduled && !site.automation?.enabled) || !validation.valid || validation.score < 85) return 0;
        if (article.automationScheduled && article.dailySlot && site.automation?.daily) {
          const others = await this.store.list('article', workspace, site.id);
          if (others.some(a => !a.news && a.status === 'published' && (a.dailySlot === article.dailySlot || at - Date.parse(a.publishedAt) < 3600000))) return 0;
        }
        const published = { ...article, status: 'published', publishedAt: at.toISOString() };
        await this.store.put('article', workspace, article.siteId, published);
        if (dailyNews) {
          site.newsroom.dailyStatus='Published '+article.news.day;
          await this.store.put('site',workspace,site.id,site);
        } else await this.social.prepare(workspace, site, published, true);
        await this.store.audit(workspace, article.siteId, 'article.published', article.id);
        return 1;
      }, workspace);
    }
    return { published: count };
  }
  async delivered(siteId, key, slug, pagination = {}) {
    requireValue(typeof key === 'string' && key.length > 20, 'Valid website delivery key required.', 401);
    const record = await this.store.findDeliverySite(siteId, hash(key));
    requireValue(record, 'Valid website delivery key required.', 401);
    const result = await this.store.published(record.workspace, siteId, { ...pagination, slug });
    const project = a => { const content = normalizeArticle(a.content); return { id: a.id, ...content, ...(a.news && {news:{desk:a.news.desk,corrections:a.news.corrections,checkedAt:a.news.packet.checkedAt}}), references: content.references.map(({ title, url }) => ({ title, url })), publishedAt: a.publishedAt, updatedAt: a.updatedAt || a.publishedAt, html: renderArticle(content,a.news) }; };
    if (slug) { requireValue(result, 'Article not found.', 404); return project(result); }
    return { articles: result.items.map(project), total: result.total, offset: result.offset, limit: result.limit };
  }
  async reserved(workspace, siteId) { return this.store.reserved(workspace, siteId, now().slice(0, 7)); }
  async startGeneration(workspace, topicId) {
    requireValue(this.provider?.ready, 'AI is not configured. Configure the server provider settings, or create a draft manually.', 503);
    const job = (await this.store.transaction(async () => {
      const topic = (await this.need('topic', workspace, topicId)), site = (await this.need('site', workspace, topic.siteId));
      requireValue(!topic.news, "Use the newsroom to retry a news event.");
      requireValue(!site.generationPaused, 'Generation is paused for this website.', 409);
      if (isTaaweel(site.url)) {
        requireValue(site.approvedLinks.some(link=>taaweelPublic(link.url)) || await this.knowledge.engine(workspace,site.id).hasDocuments(),
          'Sync Taaweel knowledge or add an approved public resource before generation.');
      } else {
        requireValue(site.approvedLinks.length >= 3 && site.approvedLinks.some(l => l.service), 'The website needs at least three safe internal links, including a service link, before paid generation.');
      }
      requireValue(!topic.articleId && topic.status !== 'generating', 'This topic already has a draft or an active job.', 409);
      requireValue(site.jobBudgetCents > 0 && (await this.reserved(workspace, site.id)) + site.jobBudgetCents <= site.monthlyBudgetCents, 'Not enough unreserved monthly budget.', 409);
      const monthJobs = (await this.store.list('job', workspace, site.id)).filter(j => !j.news && j.createdAt.startsWith(now().slice(0, 7)));
      requireValue(new Set(monthJobs.map(j => j.topicId)).size < site.monthlyVolume || monthJobs.some(j => j.topicId === topic.id), 'Monthly generation target reached.', 409);
      const pendingArticles = (await this.store.list('article', workspace, site.id)).filter(a => !a.news && ['draft', 'rejected'].includes(a.status) && (site.automation?.mode !== 'automatic' || a.automationGenerated));
      requireValue(pendingArticles.length + (await this.store.list('job', workspace, site.id)).filter(j => !j.news && ['queued', 'running'].includes(j.status)).length < site.reviewCapacity, 'Review queue is at capacity.', 409);
      const previous = (await this.store.list('job', workspace, site.id)).find(j => j.topicId === topicId && j.research?.sources?.length >= 2 &&
        (!isTaaweel(site.url) || Array.isArray(j.research.requiredWebsiteSources)));
      const job = { id: randomUUID(), siteId: site.id, topicId, status: 'queued', stage: 'queued', attempts: 0, createdAt: now(), reservedCents: site.jobBudgetCents, costStatus: 'unreconciled', research: previous?.research || null, websiteKnowledge: previous?.websiteKnowledge || null, usage: [], settings: { site: this.safeSite(site), models: this.provider.models, promptVersion: '4', schemaVersion: '1', maxWritingPasses: 3, maxJobAttempts: 2 } };
      (await this.store.put('job', workspace, site.id, job)); (await this.store.put('topic', workspace, site.id, { ...topic, status: 'generating' }));
      (await this.store.audit(workspace, site.id, 'generation.queued', job.id)); return job;
    }, workspace));
    return job;
  }
  async retryTechnicalJob(workspace, id) {
    return this.store.transaction(async () => {
      const failed = await this.need('job', workspace, id);
      requireValue(failed.status === 'failed' && !failed.news && !failed.rewriteId &&
        recordedFailure(failed)?.retryable === true,
        'Only failed, retryable technical jobs without a replacement can be rerun.', 409);
      const siblings = (await this.store.list('job', workspace, failed.siteId)).filter(job => job.topicId === failed.topicId);
      requireValue(!siblings.some(job => ['queued','running'].includes(job.status) ||
        (job.id !== failed.id && job.createdAt > failed.createdAt)),
        'This topic already has a newer or active generation attempt.', 409);
      const fresh = await this.startGeneration(workspace, failed.topicId);
      const topic = await this.need('topic', workspace, failed.topicId);
      Object.assign(fresh, {
        ...(failed.automationGenerated && {automationGenerated:true}),
        ...(failed.dailySlot && {dailySlot:failed.dailySlot}),
        ...(failed.fixedTitle && {fixedTitle:failed.fixedTitle}),
        rewriteOf:failed.id,
        stage:'queued for technical retry'
      });
      if (topic.autoDiscover && !topic.discoveredAt) fresh.research = null;
      await this.store.put('job', workspace, failed.siteId, fresh);
      await this.store.put('job', workspace, failed.siteId, { ...failed, rewriteId:fresh.id });
      await this.store.audit(workspace, failed.siteId, 'generation.technical_retry_queued', fresh.id);
      return fresh;
    }, workspace);
  }
  async runJob(workspace, id, { deadlineAt = Infinity } = {}) {
    if (this.running.has(id)) return;
    this.running.add(id);
    let job;
    const ensureTime = duration => {
      if (Date.now() + duration >= deadlineAt) throw Object.assign(new Error('Worker time budget reached. Progress saved for the next cron run.'), { safe: true, workerYield: true });
    };
    const time = (label, operation) => timedOperation(message => console.log(`[worker] ${now()} job=${id} ${message}`), label, operation);
    try {
      const claimStarted = Date.now();
      console.log(`[worker] ${now()} job=${id} before claiming job`);
      job = await this.store.transaction(async () => {
        const queued = await this.need('job', workspace, id);
        if (queued.status !== 'queued' || Date.parse(queued.retryAt) > Date.now()) return null;
        const currentSite = await this.need('site', workspace, queued.siteId);
        if (currentSite.generationPaused || (queued.automationGenerated && !currentSite.automation?.enabled)) return null;
        if (queued.automationGenerated) {
          const jobs = await this.store.list('job', workspace, queued.siteId);
          if (jobs.some(job => job.automationGenerated && job.status === 'running')) return null;
        }
        queued.status = 'running';
        queued.retryAt = null;
        queued.attempts = (queued.attempts || 0) + 1;
        await this.store.put('job', workspace, queued.siteId, queued);
        return queued;
      }, workspace);
      console.log(`[worker] ${now()} job=${id} after claiming job claimed=${!!job} elapsedMs=${Date.now() - claimStarted}`);
      if (!job) return;
      let topic = (await this.need('topic', workspace, job.topicId)); const site = { ...job.settings?.site };
      if (job.fixedTitle) {
        topic = { ...topic, title: job.fixedTitle, fixedTitle: job.fixedTitle };
        if (topic.discoveredAt) topic.autoDiscover = false;
      }
      const checkpoint = async patch => { Object.assign(job, patch); (await this.store.put('job', workspace, job.siteId, job)); };
      if (job.news) return await this.news.run(workspace,job,topic,checkpoint,ensureTime);
      const taaweel = isTaaweel(site.url);
      const getKnowledge = (subject, audience = '') => this.knowledge.context(workspace, site.id, `${subject.autoDiscover ? (subject.themes || []).join(' ') : subject.title} ${subject.brief || ''} ${audience}`, {
        editorial: taaweel,
        urls: [...(subject.sourceUrls || []), ...(subject.brief?.match(/https?:\/\/[^\s<>"|]+/gi) || []).map(url => url.replace(/[.,);]+$/, ''))]
      });
      const knowledgeText = knowledge => knowledge.passages.map(passage => `URL: ${passage.url}\nTitle: ${passage.title}\nFetched: ${passage.fetchedAt}\n${passage.text}`).join('\n\n---\n\n');
      const reuseKnowledge = job.websiteKnowledge && (!taaweel || job.research || job.websiteKnowledge.catalog);
      const knowledge = reuseKnowledge ? job.websiteKnowledge : await getKnowledge(topic, taaweel && !topic.autoDiscover ? '' : site.audience || '');
      site.knowledgeContext = knowledgeText(knowledge);
      if (taaweel) {
        site.websiteCatalog = knowledge.catalog || [];
        site.lookupWebsiteKnowledge = subject => subject.id === topic.id ? knowledge : getKnowledge(subject);
      }
      if (!job.websiteKnowledge && knowledge.passages.length) await checkpoint({ websiteKnowledge: knowledge });
      if (!job.research) {
        ensureTime(6 * 60000);
        (await checkpoint({ stage: 'research' }));
        if (topic.autoDiscover) {
          const topics = await this.store.list('topic', workspace, site.id);
          topic.existingTitles = [...new Set([...(topic.existingTitles || []), ...topics.filter(item => item.id !== topic.id).map(item => item.title)])];
        }
        const { websiteKnowledge: researchedKnowledge, ...research } = await time('AI research', () => this.provider.research(topic, site, job.settings.models.research));
        const researchUsage = (research.usages?.length ? research.usages : [research.usage]).filter(Boolean);
        await checkpoint({ research, ...(researchedKnowledge && { websiteKnowledge: researchedKnowledge }), usage: [...job.usage, ...researchUsage.map((usage, index) => ({ stage: researchUsage.length > 1 ? `research ${index + 1}` : 'research', ...usage }))] });
      }
      if (topic.autoDiscover && !topic.discoveredAt) {
        const selected = job.research.selectedTopic;
        requireValue(selected, taaweel ? 'Topic discovery did not return a valid question and a source from Taaweel’s saved pages.' : 'Website topic discovery returned an invalid topic. The job stopped before writing.');
        const normalized = selected.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        topic = await this.store.transaction(async () => {
          const topics = await this.store.list('topic', workspace, site.id);
          requireValue(!topics.some(item => item.id !== topic.id && item.normalized === normalized), 'Website research selected a duplicate topic. The job stopped before writing.');
          const discovered = { ...topic, ...selected, normalized, discoveredAt: now() };
          await this.store.put('topic', workspace, site.id, discovered);
          await this.store.audit(workspace, site.id, 'topic.discovered', topic.id);
          return discovered;
        }, workspace);
        if (!taaweel) await checkpoint({ websiteKnowledge: await getKnowledge(topic) });
      }
      if (job.websiteKnowledge) site.knowledgeContext = knowledgeText(job.websiteKnowledge);
      const contextLinks = taaweel ? linkingPlan(site,job.websiteKnowledge) : [];
      site.approvedLinks = validationSite(site,{contextLinks}).approvedLinks;
      requireValue(job.research.sources.length >= 2, 'Research returned fewer than two usable sources. Revise the topic and retry.');
      let content = job.candidate, validation = job.validation;
      const maxWritingPasses = Math.max(1, Math.min(3, Number(job.settings.maxWritingPasses) || 3));
      const previousPass = job.writingPass || (validation ? 1 : 0);
      const writingPasses = validation?.valid ? [] : Array.from({ length: Math.max(0, maxWritingPasses - previousPass) }, (_, index) => previousPass + index + 1);
      for (const pass of writingPasses) {
        ensureTime(4 * 60000);
        (await checkpoint({ stage: `writing ${pass}`, writingPass: pass }));
        const writingModel = pass === 1 ? job.settings.models.writing : (job.settings.models.repair || job.settings.models.writing);
        let result;
        const recordWritingCalls = async details => {
          const usages = (details.usages?.length ? details.usages : [details.usage]).filter(Boolean);
          await checkpoint({ usage: [...job.usage, ...usages.map((usage, index) => ({ ...usage, stage: `writing ${pass} call ${index + 1}` }))],
            providerDiagnostics: [...(job.providerDiagnostics || []), ...(details.diagnostics || []).map(diagnostic => ({ ...diagnostic, stage: `writing ${pass}` }))] });
        };
        try {
          result = await time(`AI writing pass=${pass}`, () => this.provider.write(topic, site, job.research, validation?.errors || [], writingModel, content));
        } catch (error) {
          await recordWritingCalls(error);
          error.callsRecorded = true;
          if (!error.formatFailure || pass === maxWritingPasses) throw error;
          validation = { valid: false, errors: ['The previous response was empty, truncated, or invalid JSON. Return a complete valid article JSON object matching the schema.'] };
          await checkpoint({ validation, lastWritingError: error.message });
          continue;
        }
        await recordWritingCalls(result);
        content = normalizeArticle(result.article);
        if (job.fixedTitle) content.title = job.fixedTitle;
        const sourceUrls = new Set(job.research.sources.map(s => s.url));
        validation = validateArticle(content, site);
        if (content.references.some(r => !sourceUrls.has(r.url))) validation.errors.push('Writer references must match captured research sources.');
        if (taaweel) {
          const numbers = citedReferenceNumbers(content);
          const cited = content.references.filter((_, index) => numbers.has(index + 1));
          const firstParty = new Set(job.research.sources.filter(source => source.kind === 'first_party').map(source => source.url));
          const required = job.research.requiredWebsiteSources || [];
          if (numbers.size === 0) validation.errors.push('Use [ref:1] style citations in the article body that match the References list.');
          if (!cited.some(reference => sourceUrls.has(reference.url) && !firstParty.has(reference.url))) validation.errors.push('Cite an independent research source in the article body.');
          if (required.length && !cited.some(reference => required.includes(reference.url))) validation.errors.push('Cite at least one of the requested Taaweel pages in the article body.');
          if (!required.length && firstParty.size && !cited.some(reference => firstParty.has(reference.url))) validation.errors.push('Cite a relevant Taaweel source in the article body.');
        }
        validation.valid = validation.errors.length === 0;
        (await checkpoint({ candidate: content, validation }));
        if (validation.valid) break;
      }
      requireValue(validation?.valid, `Draft failed validation after ${maxWritingPasses} writing attempts. Inspect the job validation details; no article was approved.`);
      // Reject duplicates before paid image calls, then recheck in the creation transaction.
      const existingArticles = await this.store.list('article', workspace, site.id);
      requireValue(!existingArticles.some(a => a.content.slug === content.slug), 'Generated slug already exists.');
      if (taaweel && topic.autoDiscover)
        requireValue(!existingArticles.some(a => similarTitle(a.content.title, content.title)), 'Another article already answers this question. Select a different angle.');
      if (site.imageGeneration?.autoGenerate && site.imageGeneration.provider !== 'none') {
        await checkpoint({ stage: 'images' });
        if (!content.coverImage?.url) { ensureTime(3 * 60000); const cover = await time('AI cover image', () => this.createImage(content, site, 'cover', 0)); content.coverImage = cover.image; await checkpoint({ candidate: content, usage: [...job.usage, { stage: 'cover image', ...cover.usage }] }); }
        const count = Math.min(site.imageGeneration.inlineImageCount || 0, content.sections.length);
        for (const index of this.imageSectionIndexes(content, count)) if (!content.sections[index].image?.url) { ensureTime(3 * 60000); const result = await time(`AI section image index=${index}`, () => this.createImage(content, site, 'section', index)); content.sections[index].image = result.image; await checkpoint({ candidate: content, usage: [...job.usage, { stage: `section image ${index + 1}`, ...result.usage }] }); }
      }
      (await this.store.transaction(async () => {
        const currentTopic = (await this.need('topic', workspace, topic.id));
        requireValue(!currentTopic.articleId, 'Topic already has an article.', 409);
        requireValue(!(await this.store.list('article', workspace, site.id)).some(a => a.content.slug === content.slug), 'Generated slug already exists.');
        if (taaweel && topic.autoDiscover) requireValue(!(await this.store.list('article',workspace,site.id)).some(a=>similarTitle(a.content.title,content.title)), 'Another article already answers this question. Select a different angle.');
        const article = { id: randomUUID(), topicId: topic.id, siteId: site.id, status: 'draft', revision: 1, approvedRevision: null, scheduledAt: null, createdAt: now(), automationGenerated: job.automationGenerated === true, ...(job.dailySlot && { dailySlot: job.dailySlot }), content, research: job.research, ...(taaweel && {contextLinks}) };
        (await this.store.put('article', workspace, site.id, article));
        await this.social.prepare(workspace, await this.need('site', workspace, site.id), article);
        (await this.store.put('topic', workspace, site.id, { ...currentTopic, status: 'review', articleId: article.id }));
        (await checkpoint({ status: 'completed', stage: 'review', error: null, failure: null, providerError: null, articleId: article.id, completedAt: now() }));
        (await this.store.audit(workspace, site.id, 'generation.completed', id));
      }, workspace));
    } catch (error) {
      if (job) {
        (await this.store.transaction(async () => {
          const safeMessage = error instanceof AppError || error.safe ? error.message : 'Generation failed. Check provider configuration and retry.';
          if (!error.callsRecorded) {
            job.usage = [...job.usage, ...(error.usages || []).map((usage, index) => ({ ...usage, stage: `${job.stage} call ${index + 1}` }))];
            job.providerDiagnostics = [...(job.providerDiagnostics || []), ...(error.diagnostics || []).map(diagnostic => ({ ...diagnostic, stage: job.stage }))];
          }
          await this.recordFailure(workspace, job, safeMessage, error.providerError, error.workerYield, error.failureCode || (error.retryable === true ? 'provider_temporary' : null));
        }, workspace));
      }
    } finally { this.running.delete(id); }
  }
  // Called within the workspace transaction so a slot and topic never have two active owners.
  async recordFailure(workspace, job, message, providerError = null, yielded = false, failureCode = null) {
    const site = await this.need('site', workspace, job.siteId);
    const topic = await this.need('topic', workspace, job.topicId);
    if (topic.articleId) {
      await this.store.put('job', workspace, job.siteId, { ...job, status: 'failed', completedAt: now(),
        error: 'Topic already has an article. No retry was queued.', failure: generationFailure(job, 'Topic already has an article. No retry was queued.', null, 'duplicate'), rewriteBlocked: true });
      return;
    }
    const automatic = job.automationGenerated && site.automation?.enabled && site.automation.mode === 'automatic';
    const failure = yielded ? null : generationFailure(job, message, providerError, failureCode);
    const recover = automatic && !job.rewriteOf && failure?.retryable;
    const retry = recover && !job.retryScheduledAt && !yielded;
    const queued = yielded || retry;
    const failedAt = now();
    const title = job.fixedTitle || ((!topic.autoDiscover || topic.discoveredAt) ? topic.title : null);
    const saved = { ...job, status: queued ? 'queued' : 'failed',
      stage: yielded ? 'waiting for next worker pass' : retry ? 'waiting to retry in 10 minutes' : job.stage + ' failed',
      attempts: yielded ? Math.max(0, job.attempts - 1) : job.attempts,
      error: yielded ? null : message, failure, providerError, retryAt: null };
    if (retry) {
      saved.retryScheduledAt = failedAt;
      saved.retryAt = new Date(Date.parse(failedAt) + 600000).toISOString();
      saved.firstFailure = { stage: job.stage, message, errors: job.validation?.errors || [] };
      saved.fixedTitle = title;
      // Reopen the last pass rather than immediately failing an exhausted validation loop.
      if (job.writingPass && !job.validation?.valid) saved.writingPass = Math.max(0, job.writingPass - 1);
      if (!title || !job.research?.sources || job.research.sources.length < 2) saved.research = null;
    }
    if (!queued) saved.completedAt = failedAt;
    await this.store.put('topic', workspace, job.siteId, { ...topic, status: queued ? 'generating' : 'failed' });
    if (recover && !queued) {
      await this.store.put('job', workspace, job.siteId, saved);
      try {
        const fresh = await this.startGeneration(workspace, job.topicId);
        Object.assign(fresh, { automationGenerated: true, dailySlot: job.dailySlot, rewriteOf: job.id,
          fixedTitle: title, stage: title ? 'queued for fresh writing with same title' : 'queued for fresh discovery',
          research: title && job.research?.sources?.length >= 2 ? job.research : null });
        await this.store.put('job', workspace, job.siteId, fresh);
        saved.rewriteId = fresh.id;
        await this.store.audit(workspace, job.siteId, 'generation.rewrite_queued', fresh.id);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        saved.error += ' Fresh writing blocked. ' + error.message;
        saved.rewriteBlocked = true;
      }
    }
    await this.store.put('job', workspace, job.siteId, saved);
    await this.store.audit(workspace, job.siteId, queued ? 'generation.retry_queued' : 'generation.failed', job.id);
  }
  async recoverInterrupted() {
    for (const { workspace, value } of await this.store.all('job')) if (value.status === 'running') {
      await this.store.transaction(async () => {
        const job = await this.need('job', workspace, value.id);
        if (job.status === 'running') await this.recordFailure(workspace, job,
          'Server restarted during a paid call. Check provider billing. Completed research is retained.');
      }, workspace);
    }
  }
}
