import test from 'node:test';
import assert from 'node:assert/strict';
import { testDatabase } from './mysql-helper.js';
import { Domain } from '../src/domain.js';
import { createProvider } from '../src/provider.js';
import { website, validArticle } from './helpers.js';

async function setup(t, overrides = {}) {
  const { store } = await testDatabase(t);
  await store.createWorkspace('automation-test', 'Automation');
  let calls = 0;
  const provider = { ready: true, models: { research: 'test', writing: 'test' },
    research: async topic => { calls++; return { memo: 'Test only', sources: validArticle().references,
      selectedTopic: topic.autoDiscover ? { title: 'How can publishing automation save time?', query: 'publishing automation', group: 'Automation', brief: 'A researched guide.' } : null, usage: {} }; },
    write: async () => ({ article: validArticle(), usage: {} }) };
  const domain = new Domain(store, provider), site = await domain.saveSite('automation-test', website(overrides));
  const config = (enabled = true, mode = 'automatic') => domain.configureAutomation('automation-test', site.id, { enabled, mode, themes: ['publishing workflows'] });
  const list = kind => store.list(kind, 'automation-test', site.id);
  return { store, domain, site, config, list, calls: () => calls };
}
test('economy model defaults require key and explicit generation opt-in', () => {
  assert.deepEqual(createProvider({}).models, { research: 'gemini-3.5-flash-lite', writing: 'gemini-3.5-flash-lite', repair: 'gemini-3.8-flash' });
  assert.equal(createProvider({ GEMINI_API_KEY: 'test', ALLOW_PAID_GENERATION: 'true' }).ready, true);
  assert.equal(createProvider({ GEMINI_API_KEY: 'test' }).ready, false);
});
test('automatic flow creates one job under concurrent ticks, paces, publishes and delivers once', async t => {
  const { domain, config, list, site } = await setup(t);
  await config();
  await Promise.all([domain.automate(), domain.automate()]);
  const jobs = await list('job'); assert.equal(jobs.length, 1);
  assert.equal((await list('topic'))[0].autoDiscover, true);
  await domain.runJob('automation-test', jobs[0].id);
  assert.equal((await list('topic'))[0].title, 'How can publishing automation save time?');
  assert.equal((await list('article'))[0].status, 'draft');
  await domain.automate();
  const article = (await list('article'))[0];
  assert.equal(article.status, 'scheduled'); assert.equal(article.approvedRevision, null);
  assert.equal(article.automaticRevision, 1);
  const due = new Date(Date.now() + 10000);
  assert.equal((await domain.publishDue(due)).published, 1);
  assert.equal((await domain.publishDue(due)).published, 0);
  assert.equal((await list('job')).length, 1);
  const { key } = await domain.rotateKey('automation-test', site.id);
  assert.equal((await domain.delivered(site.id, key)).articles.length, 1);
});
test('hands-off discovery needs no themes and prepares safe internal links', async t => {
  const { domain, site, list } = await setup(t, { approvedLinks: [] });
  await domain.configureAutomation('automation-test', site.id, { enabled: true, mode: 'automatic', themes: [] });
  await domain.automate();
  const [job] = await list('job'), [topic] = await list('topic');
  assert.ok(job); assert.equal(topic.autoDiscover, true); assert.deepEqual(topic.themes, []);
  const prepared = await domain.need('site', 'automation-test', site.id);
  assert.equal(prepared.approvedLinks.length, 3);
  assert.ok(prepared.approvedLinks.some(link => link.service));
});
test('manual clicks queue distinct same-day articles while an automatic run is outstanding', async t => {
  const { domain, config, list, site } = await setup(t, { monthlyVolume: 3 });
  await config(); await domain.automate();
  const requestAt = new Date();
  assert.ok(new Date((await domain.need('site', 'automation-test', site.id)).automation.nextRunAt) > requestAt);
  const newRuns = await Promise.all([
    domain.runAutomationNow('automation-test', site.id, requestAt),
    domain.runAutomationNow('automation-test', site.id, requestAt)
  ]);
  const jobs = await list('job');
  assert.equal(jobs.length, 3);
  assert.equal(new Set(jobs.map(job => job.topicId)).size, 3);
  assert.ok(newRuns.every(run => jobs.some(job => job.id === run.jobId && job.status === 'queued')));
  await assert.rejects(domain.runAutomationNow('automation-test', site.id, requestAt), /Monthly generation target reached/);
  assert.equal((await list('job')).length, 3);
});
test('manual run acknowledges inspected failures and queues a fresh article', async t => {
  const { domain, config, list, store, site } = await setup(t);
  await config(); await domain.automate();
  const [failed] = await list('job');
  await store.put('job', 'automation-test', site.id, { ...failed, status: 'failed', stage: 'research failed', error: 'Too few sources.' });
  const [topic] = await list('topic'); await store.put('topic', 'automation-test', site.id, { ...topic, status: 'failed' });
  await domain.runAutomationNow('automation-test', site.id);
  const jobs = await list('job'), updatedSite = await domain.need('site', 'automation-test', site.id);
  assert.equal(jobs.length, 2); assert.ok(updatedSite.automation.acknowledgedFailures.includes(failed.id));
  assert.equal(jobs.filter(job => job.status === 'queued').length, 1);
});
test('pause blocks queued paid calls and automatic publication until resume', async t => {
  const { domain, config, list, calls } = await setup(t);
  await config(); await domain.automate();
  const job = (await list('job'))[0];
  await config(false); await domain.runJob('automation-test', job.id);
  assert.equal(calls(), 0); assert.equal((await list('job'))[0].status, 'queued');
  await config(); await domain.runJob('automation-test', job.id); await domain.automate();
  await config(false);
  assert.equal((await domain.publishDue(new Date(Date.now() + 10000))).published, 0);
  await config(); assert.equal((await domain.publishDue(new Date(Date.now() + 10000))).published, 1);
});
test('review mode requires approval; manual drafts never gain automatic approval', async t => {
  const { domain, config, list, site } = await setup(t);
  await config(true, 'review'); await domain.automate();
  await domain.runJob('automation-test', (await list('job'))[0].id); await domain.automate();
  let article = (await list('article'))[0]; assert.equal(article.status, 'draft');
  await domain.transition('automation-test', article.id, 'approve', { revision: 1, evidenceReviewed: true }, 'editor');
  await domain.automate(); assert.equal((await list('article'))[0].status, 'scheduled');
  const topic = await domain.createTopic('automation-test', site.id, { title: 'Manual article stays private' });
  article = await domain.createDraft('automation-test', topic.id);
  await domain.saveArticle('automation-test', article.id, { revision: 1, content: validArticle({ slug: 'manual-private' }) });
  await config(); await domain.automate();
  assert.equal((await domain.articleDetail('automation-test', article.id)).status, 'draft');
});
test('missing key, budget exhaustion, failed jobs and theme exhaustion do not trigger paid loops', async t => {
  const { domain, config, list, store, site } = await setup(t, { monthlyBudget: 0, jobBudget: 0 });
  await config(); domain.provider.ready = false; await domain.automate();
  assert.equal((await list('topic')).length, 0);
  domain.provider.ready = true; await domain.automate(); await domain.automate();
  assert.equal((await list('job')).length, 0); assert.equal((await list('topic')).length, 1);
  await domain.saveSite('automation-test', website(), site.id);
  domain.provider.research = async () => { throw Object.assign(new Error('Mock failure'), { safe: true, retryable: false }); };
  await domain.automate(); const failedJob = (await list('job'))[0];
  await domain.runJob('automation-test', failedJob.id);
  await domain.runJob('automation-test', failedJob.id);
  await domain.runJob('automation-test', failedJob.id);
  await domain.automate(); await domain.automate();
  assert.equal((await list('job')).length, 1);
  assert.equal((await list('job'))[0].attempts, 1);
  assert.equal((await list('job'))[0].status, 'failed');
  assert.equal((await list('job'))[0].failure.retryable, false);
  await assert.rejects(() => domain.configureAutomation('other', site.id, { enabled: true, mode: 'automatic', themes: [] }), /Not found/);
});
test('failed discovery retries once before one fresh job, then stops', async t => {
  const { domain, config, list, store } = await setup(t);
  domain.provider.research = async () => { throw Object.assign(new Error('Provider returned HTTP 429.'), { safe: true, retryable: true }); };
  await config(); await domain.automate(); const job = (await list('job'))[0];
  await domain.runJob('automation-test', job.id);
  let waiting = (await list('job'))[0];
  assert.equal(waiting.status, 'queued'); assert.match(waiting.stage, /waiting to retry/);
  assert.equal(waiting.attempts, 1); assert.ok(new Date(waiting.retryAt) > new Date());
  assert.equal((await store.queuedJobs(2)).length, 0);
  waiting.retryAt = new Date(0).toISOString(); await store.put('job', 'automation-test', waiting.siteId, waiting);
  await domain.runJob('automation-test', job.id);
  const failed = await store.get('job','automation-test',job.id);
  assert.equal(failed.status,'failed'); assert.equal(failed.attempts,2);
  assert.ok(failed.rewriteId);
  await domain.runJob('automation-test',failed.rewriteId);
  assert.equal((await list('job')).length,2);
  assert.ok((await list('job')).every(j => j.status === 'failed'));
});
test('paused automated jobs do not occupy worker selection slots', async t => {
  const { domain, config, list, store } = await setup(t);
  await config(); await domain.automate();
  assert.equal((await store.queuedJobs(2)).length, 1);
  await config(false);
  assert.equal((await store.queuedJobs(2)).length, 0);
  assert.equal((await list('job'))[0].status, 'queued');
});

const schedule = { times: ['08:00','14:00','20:00'], recover: true };
test('daily Karachi slots prepare early, publish at the due time once and respect pause', async t => {
  const { domain, site, list, config } = await setup(t);
  const save = daily => domain.configureAutomation('automation-test', site.id, { enabled: true, mode: 'automatic', daily });
  await assert.rejects(save({ times: ['08:00','08:00','22:00'] }), /distinct/);
  await save(schedule);
  const tick = hour => new Date('2030-01-10T' + hour + ':00Z');
  await domain.automate(tick('02:00'));
  const first = (await list('job'))[0];
  assert.equal(first.dailySlot, '2030-01-10T08:00');
  await domain.runJob('automation-test', first.id);
  await domain.automate(tick('02:59'));
  assert.equal((await list('article'))[0].status, 'draft');
  await Promise.all([domain.automate(tick('03:00')), domain.automate(tick('03:00'))]);
  assert.equal((await domain.publishDue(tick('03:00'))).published, 1);
  assert.equal((await domain.publishDue(tick('03:00'))).published, 0);
  await config(false);
  const count = (await list('job')).length;
  await domain.automate(tick('09:00'));
  assert.equal((await list('job')).length, count);
});
test('daily writing validation rejection is terminal and retains recorded issues', async t => {
  const { domain, site, store, list } = await setup(t, {reviewCapacity:1});
  const workspace = 'automation-test';
  await domain.configureAutomation(workspace, site.id, { enabled: true, mode: 'automatic', daily: schedule });
  await domain.automate(new Date('2030-01-10T03:00Z'));
  const [job] = await list('job');
  let writes = 0;
  domain.provider.write = async () => { writes++; return {article:validArticle({sections:[]})}; };
  await domain.runJob(workspace,job.id);
  const failed = await store.get('job',workspace,job.id);
  assert.equal(writes,3);
  assert.equal(failed.status,'failed');
  assert.equal(failed.failure.code,'draft_validation');
  assert.equal(failed.failure.retryable,false);
  assert.ok(failed.failure.details.some(detail => /900 words/.test(detail)));
  assert.ok(!failed.rewriteId && !failed.retryAt);
  assert.equal((await list('job')).length,1);
});
test('interrupted paid call needs review and never queues another paid job', async t => {
  const { domain, config, site, store, list } = await setup(t);
  await config(); await domain.automate();
  const [job] = await list('job');
  await store.put('job','automation-test',site.id,{...job,status:'running',retryScheduledAt:new Date().toISOString()});
  await domain.recoverInterrupted();
  const [failed] = await list('job');
  assert.equal((await list('job')).length,1);
  assert.equal(failed.failure.code,'interrupted');
  assert.equal(failed.failure.retryable,false);
  assert.match(failed.error,/Check provider billing/);
});
test('technical rerun keeps the topic, links the replacement, and refuses duplicates', async t => {
  const { domain, config, site, store, list } = await setup(t);
  const workspace = 'automation-test';
  await config(); await domain.automate();
  const [job] = await list('job');
  const topic = await store.get('topic',workspace,job.topicId);
  await store.put('topic',workspace,site.id,{...topic,status:'failed'});
  const failed = {...job,status:'failed',error:'Another article already answers this question.'};
  await store.put('job',workspace,site.id,failed);
  await assert.rejects(() => domain.retryTechnicalJob(workspace,job.id), /Only failed, retryable technical jobs/);
  await store.put('job',workspace,site.id,{...failed,error:'Google Gemini network request failed or timed out.'});
  const fresh = await domain.retryTechnicalJob(workspace,job.id);
  assert.equal(fresh.topicId,job.topicId);
  assert.equal(fresh.rewriteOf,job.id);
  assert.equal(fresh.status,'queued');
  assert.equal((await store.get('job',workspace,job.id)).rewriteId,fresh.id);
  await assert.rejects(() => domain.retryTechnicalJob(workspace,job.id), /Only failed, retryable technical jobs/);
});
test('existing Taaweel automatic setup adopts the daily plan once and honors opting out', async t => {
  const { store, domain, site } = await setup(t);
  const id = 'ace51f3f-55a2-4323-ae4c-249f425c56f8';
  const workspace = 'automation-test';
  await store.put('site',workspace,id,{...site,id,url:'https://taaweel.snapkodex.com/',monthlyVolume:90,
    automation:{enabled:true, mode:'automatic'}, generationPaused:true});
  await domain.automate(new Date('2026-12-17T05:00Z'));
  const saved = await store.get('site',workspace,id);
  assert.deepEqual(saved.automation.daily,{...schedule,start:'2026-12-16T00:00'});
  assert.equal((await store.list('job',workspace,id)).length,0);
  await domain.configureAutomation(workspace,id,{enabled:true,mode:'automatic',daily:null});
  await domain.automate();
  assert.equal((await store.get('site',workspace,id)).automation.daily,null);
});
