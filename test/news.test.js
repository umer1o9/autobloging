import { newsReadiness, configureDailyNews, taaweelId, feeds, candidates, chooseStory } from '../src/daily-news.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { testDatabase } from './mysql-helper.js';
import { website } from './helpers.js';
import { Domain } from '../src/domain.js';
import { localClock } from '../src/daily.js';
import { createProvider } from '../src/provider.js';
import { parseSources, feedItems, verifyPacket, mergeLeads } from '../src/news.js';

const lines='report | https://a.example.org/event\nreport | https://independent.example.net/news\nquran | https://text.example.com/49/6 | 49:6 Test translator\ntafsir | https://study.example.com/ref | Test commentary';
const snippets=['Synthetic report one describes an event','Independent coverage of the same fixture','49:6 test translation placeholder only','Commentary placeholder for the sandbox'];
const documents=parseSources(lines).map((s,i)=>({...s,text:snippets[i]+' Only for automated tests, no real claim or religious quotation is represented by these synthetic documents.'}));
const evidence=documents.map((s,i)=>({id:String(s.id),quote:snippets[i]}));
const packet={headline:'How should we assess the sandbox event?',summary:'A sandbox event was reported.',uncertainty:'The size remains unclear.',
  claims:[{status:'verified',text:'A synthetic event',evidence:evidence.slice(0,2)}],
  scriptural:evidence.slice(2).map(e=>({...e,note:'Synthetic context'}))};
const input={title:'An event reported by two independent outlets',desk:'Science',sources:lines};
test('source checks reject unmatched quotations, repeated publishers and unverified events',()=>{
  assert.throws(()=>parseSources(lines.replace('example.net','example.org')),/distinct publishers/);
  assert.throws(()=>parseSources(lines.replace('text.example.com/49/6','taaweel.snapkodex.com/dashboard')),/public HTTPS/);
  assert.throws(()=>parseSources(lines+'\nhadith | https://example.net/2 | Unknown'),/grade/);
  assert.throws(()=>parseSources(lines+'\nhadith | https://example.net/2 | Sahih collection 42'),/grade/);
  assert.equal(parseSources(lines+'\nhadith | https://example.net/2 | Collection 42 Ṣaḥīḥ (reviewer)').length,5);
  assert.throws(()=>verifyPacket({...packet,claims:[{...packet.claims[0],status:'disputed'}]},documents),/corroborated/);
  assert.throws(()=>verifyPacket(packet,documents.map((d,i)=>i===0?{...d,text:'missing'}:d)),/excerpt/);
  assert.throws(()=>verifyPacket({...packet,scriptural:[]},documents),/tafsir/);
  assert.throws(()=>verifyPacket(packet,documents.map(d=>({...d,text:snippets.join(' ')}))),/distinct outlets/);
  assert.equal(verifyPacket(packet,documents).claims[0].status,'verified');
});
test('RSS and Atom merge matching leads without promoting them to established facts',()=>{
  const rss=feedItems('<rss><channel><item><title>A new research initiative</title><link>https://example.org/news</link></item></channel></rss>','https://example.org/feed');
  const atom=feedItems('<feed><entry><title>A new research initiative</title><link href="/another"/></entry></feed>','https://example.net/feed');
  assert.deepEqual(mergeLeads([...rss,...atom])[0].alternates,['https://example.net/another']);
});
async function setup(t, assessment=packet) {
  const {store}=await testDatabase(t);
  await store.createWorkspace('workspace','Sandbox');
  const calls=[];
  const samples=['Methods and observations require independent testing with repeatable datasets and sound sampling','Institutions distribute authority and reward competing interests creating incentives for powerful groups','Families experience uncertainty differently as children depend upon stable routines at home'];
  const provider=createProvider({ALLOW_PAID_GENERATION:'true',GEMINI_API_KEY:'fixture'},async(_,opts)=>{
    const request=JSON.parse(opts.body);
    assert.equal(request.tools,undefined);
    const i=calls.length;
    calls.push(request.contents[0].parts[0].text);
    const value=i===0?assessment:{heading:'Perspective '+i,paragraphs:[(samples[i-1]+'. ').repeat(9)+' [ref:3] [ref:4]']};
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(value)}]}}]});
  });
  const domain=new Domain(store,provider);
  const site=await domain.saveSite('workspace',website({url:'https://taaweel.snapkodex.com/',approvedLinks:[]}));
  store.workerActive=true;
  domain.news.fetch=async url=>({url,type:'text/html',status:200,body:Buffer.from('<article>'+documents.find(d=>d.url===url).text+'</article>')});
  return {domain,store,site,calls};
}
test('news job shares evidence across three writers, enforces human approval and delivers only public information',async t=>{
  const {domain,store,site,calls}=await setup(t);
  const w='workspace';
  await assert.rejects(domain.news.queue('other',site.id,input),/Not found/);
  const {id}=await domain.news.queue(w,site.id,input);
  await assert.rejects(domain.news.queue(w,site.id,input),/already/);
  await domain.runJob(w,id);
  const job=await store.get('job',w,id);
  assert.equal(job.status,'completed',job.error);
  assert.equal(calls.length,4);
  assert.match(calls[1],/primary evidence/);
  assert.match(calls[2],/hidden assumption/);
  assert.match(calls[3],/human consequence/);
  assert.equal(job.usage.length,4);
  const a=await domain.articleDetail(w,job.articleId);
  assert.equal(a.status,'draft');
  assert.ok(a.validation.valid);
  const review={revision:1,evidenceReviewed:true};
  await assert.rejects(domain.transition(w,a.id,'approve',review,'editor'),/independence/);
  await domain.transition(w,a.id,'approve',{...review,newsReviewed:true},'editor');
  await domain.transition(w,a.id,'schedule',{revision:1,scheduledAt:new Date(Date.now()+30000).toISOString()},'editor');
  assert.equal((await domain.publishDue(new Date(Date.now()+60000))).published,1);
  const {key}=await domain.rotateKey(w,site.id);
  const result=await domain.delivered(site.id,key,null,{channel:'news'});
  assert.equal(result.total,1);
  assert.equal((await domain.delivered(site.id,key,null,{channel:'blog'})).total,0);
  assert.ok(!JSON.stringify(result).includes('Synthetic report one'));
  assert.match(result.articles[0].html,/AI-assisted/);
  await domain.transition(w,a.id,'unpublish',{revision:1},'editor');
  const saved=await domain.saveArticle(w,a.id,{revision:1,content:a.content,correction:'Updated the original context.'});
  assert.match(saved.html,/Updated the original context/);
  assert.equal(saved.approvedRevision,null);
});
test('unconfirmed central event stops before writing and never enters blog queue',async t=>{
  const {domain,store,site,calls}=await setup(t,{...packet,claims:[{...packet.claims[0],status:'unverified'}]});
  const {id}=await domain.news.queue('workspace',site.id,input);
  await domain.runJob('workspace',id);
  const failed=await store.get('job','workspace',id);
  assert.equal(failed.status,'failed');
  assert.match(failed.error,/corroborated/);
  assert.equal(calls.length,1);
  assert.equal((await store.list('article','workspace',site.id)).length,0);
  await assert.rejects(domain.startGeneration('workspace',failed.topicId),/newsroom/);
  await assert.rejects(domain.createDraft('workspace',failed.topicId),/newsroom/);
  const retry=await domain.news.queue('workspace',site.id,input);
  assert.equal((await store.get('job','workspace',retry.id)).topicId,failed.topicId);
});

test('disputed-only reports stay in the review record and out of writer prompts and published links',async t=>{
  const suspect='https://disputed.example.edu/news';
  const quote='A separate figure is disputed by the other sources.';
  const assessment={...packet,uncertainty:'',claims:[packet.claims[0],{text:'Disputed figure',status:'disputed',evidence:[{id:'3',quote}]}],
    scriptural:packet.scriptural.map(item=>({...item,id:String(Number(item.id)+1)}))};
  const {domain,store,site,calls}=await setup(t,assessment);
  const capture=domain.news.fetch;
  domain.news.fetch=async url=>url===suspect?{url,type:'text/html',status:200,body:Buffer.from('<article>'+quote.repeat(3)+'</article>')}:capture(url);
  const {id}=await domain.news.queue('workspace',site.id,{...input,sources:lines.replace('quran |','report | '+suspect+'\nquran |')});
  await domain.runJob('workspace',id);
  const job=await store.get('job','workspace',id);
  assert.equal(job.status,'completed',job.error);
  assert.equal(calls.slice(1).some(prompt=>prompt.includes(suspect)),false);
  const a=await domain.articleDetail('workspace',job.articleId);
  assert.equal(a.news.sources[a.news.packet.claims[1].evidence[0].id-1].url,suspect);
  assert.match(a.html,/could not independently verify/);
  assert.equal(a.content.references.length,4);
  assert.equal(a.content.references[2].url,documents[2].url);
  assert.equal(a.html.includes(suspect),false);
});

test('opt-in News release only takes a recently approved revision and stays independent of daily blog counts',async t=>{
  const {domain,store,site}=await setup(t);
  const w='workspace';
  await assert.rejects(domain.news.schedule(w,site.id,'27:11'),/valid local/);
  await domain.news.schedule(w,site.id,'00:00');
  const {id}=await domain.news.queue(w,site.id,input);
  await domain.runJob(w,id);
  const job=await store.get('job',w,id);
  assert.equal(job.status,'completed',job.error);
  assert.equal((await domain.publishDue()).published,0);
  const review={revision:1,evidenceReviewed:true,newsReviewed:true};
  await domain.transition(w,job.articleId,'approve',review,'editor');
  assert.equal((await domain.publishDue(new Date(Date.now()+2*86400000))).published,0);
  assert.equal((await domain.publishDue()).published,1);
  assert.equal((await domain.publishDue()).published,0);
  assert.equal((await domain.articleDetail(w,job.articleId)).dailySlot,undefined);
  await domain.news.schedule(w,site.id,'');
});
test('a News release queues the News URL for Relay and leaves the current blog slot open',async t=>{
  const {domain,store,site}=await setup(t);
  const w='workspace';
  const {id}=await domain.news.queue(w,site.id,input);
  await domain.runJob(w,id);
  const job=await store.get('job',w,id);
  const article=await domain.transition(w,job.articleId,'approve',{revision:1,evidenceReviewed:true,newsReviewed:true},'editor');
  const at=new Date();
  const day=localClock(site.timezone)(at).slice(0,10);
  const target={id:'fixture',label:'Sandbox',provider:'facebook'};
  domain.social.relay={fingerprint:async()=>'fixture-id'};
  await store.put('site',w,site.id,{...site,
    approvedLinks:[{title:'Search',url:site.url+'search'}],
    social:{enabled:true,platforms:['facebook'],relayTargets:{facebook:target},path:'/blog/{slug}'},
    automation:{enabled:true,mode:'automatic',daily:{start:day+'T00:00',recover:true,times:['00:00','08:00','16:00']}}});
  await domain.transition(w,article.id,'publish',{revision:1},'editor');
  const [post]=await store.query('SELECT status, JSON_UNQUOTE(JSON_EXTRACT(payload,\'$.articleUrl\')) AS url FROM social_posts WHERE article_id=?',[article.id]);
  assert.equal(post.status,'queued');
  assert.equal(post.url,site.url+'news/'+article.content.slug);
  await domain.automate(at);
  const blogs=(await store.list('job',w,site.id)).filter(j=>!j.news);
  assert.equal(blogs.length,1);
  assert.equal(blogs[0].dailySlot,day+'T00:00');
});
test('RSS monitoring uses saved feeds, deduplicates and never queues paid calls',async t=>{
  const {domain,store,site,calls}=await setup(t);
  await domain.news.configure('workspace',site.id,'https://source.example.org/feed');
  domain.news.fetch=async url=>({url,status:200,body:Buffer.from('<rss><item><title>Newsroom fixture</title><link>https://source.example.org/item</link></item></rss>')});
  await domain.news.monitor();
  await domain.news.scan('workspace',site.id);
  const saved=await domain.news.site('workspace',site.id);
  assert.equal(saved.newsroom.leads.length,1);
  assert.equal(calls.length,0);
  assert.equal((await store.list('job','workspace',site.id)).length,0);
});
test('a verse cannot point to an adjacent verse or impossible verse number',()=>{
  assert.throws(()=>parseSources(lines.replace('49:6','1:8')),/verse number/);
  assert.throws(()=>parseSources(lines.replace('text.example.com/49/6','taaweel.snapkodex.com/quran/al-hujurat/5')),/verse number/);
});


async function automaticSetup(t, verdict='pass') {
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-22T07:00:00Z')});
  const {domain,store,site,calls}=await setup(t);
  const w='workspace';
  await store.put('site',w,taaweelId,{...site,id:taaweelId});
  await configureDailyNews(store);
  const news=domain.news;
  const original=domain.provider.newsCall;
  domain.provider.newsCall=async(prompt,shape,check)=>{
    if (shape.independence) return {value:{independence:verdict,accuracy:'pass',context:'pass',safety:'pass',freshness:'pass'},usage:{model:'test'}};
    return original(prompt,shape,check);
  };
  const titles=['Observatory discovers distant planet near bright star','Distant planet discovered by observatory near bright star'];
  news.fetch=async url=>{
    const feed=feeds.findIndex(f=>f[0]===url);
    if (feed!==-1) {
      const item=feed<2?'<item><title>'+titles[feed]+'</title><link>https://'+feeds[feed][1]+'/science</link><pubDate>Tue, 22 Dec 2026 05:00:00 GMT</pubDate></item>':'';
      return {status:200,body:Buffer.from('<rss><channel>'+item+'</channel></rss>')};
    }
    const index=url.includes('bbc.co.uk')?0:url.includes('theguardian')?1:url.includes('taaweel')?2:3;
    return {type:'text/html',status:200,body:Buffer.from('<article>'+documents[index].text.repeat(6)+'</article>')};
  };
  return {domain,store,news,w,calls};
}

test('Taaweel daily News starts Dec 22 and delivers one verified release at 19:00 PKT without a human approval',async t=>{
  const {domain,store,news,w,calls}=await automaticSetup(t);
  assert.equal(await newsReadiness(domain),'waiting_for_scan');
  await news.scan(w,taaweelId);
  assert.equal(await newsReadiness(domain),'ready');
  const site=await news.site(w,taaweelId);
  assert.equal(site.newsroom.feeds.length,8);
  assert.equal(candidates(site.newsroom.items,new Date()).length,1);
  assert.equal(candidates(site.newsroom.items,new Date('2026-12-25')).length,0);
  assert.ok(chooseStory(site,[],[],new Date()));
  await news.prepareDaily(w,site,new Date('2026-12-21T14:00:00Z'));
  await news.prepareDaily(w,site,new Date('2026-12-22T06:59:00Z'));
  assert.equal((await store.list('job',w,taaweelId)).length,0);
  await news.monitor();
  await news.prepareDaily(w,site);
  const jobs=await store.list('job',w,taaweelId);
  assert.equal(jobs.length,1);
  await domain.runJob(w,jobs[0].id);
  const done=await store.get('job',w,jobs[0].id);
  assert.equal(done.status,'completed',done.error);
  assert.equal(done.usage.length,5);
  assert.equal(calls.length,4);
  assert.equal((await domain.publishDue(new Date('2026-12-22T13:59:59Z'))).published,0);
  const at=new Date('2026-12-22T14:00:00Z');
  const results=await Promise.all([domain.publishDue(at,true),domain.publishDue(at)]);
  assert.equal(results.reduce((n,x)=>n+x.published,0),1);
  const article=await store.get('article',w,done.articleId);
  assert.equal(article.publishedAt,at.toISOString());
  assert.equal(article.approvalMethod,'automated-news-checks');
  assert.ok(!article.reviewedBy);
  const {key}=await domain.rotateKey(w,taaweelId);
  assert.equal((await domain.delivered(taaweelId,key,null,{channel:'news'})).total,1);
  assert.equal((await domain.delivered(taaweelId,key,null,{channel:'blog'})).total,0);
  assert.equal((await domain.publishDue(at)).published,0);
});
test('an automated final check failure cannot release a story',async t=>{
  const {domain,store,news,w}=await automaticSetup(t,'fail');
  await news.monitor();
  const [job]=await store.list('job',w,taaweelId);
  await domain.runJob(w,job.id);
  assert.match((await store.get('job',w,job.id)).error,/Final source/);
  assert.equal((await domain.publishDue(new Date('2026-12-22T14:00:00Z'))).published,0);
  assert.deepEqual(await store.list('article',w,taaweelId),[]);
});
test('manual pause persists across restarts and a stale automated story never rolls over',async t=>{
  const {domain,store,news,w}=await automaticSetup(t);
  await news.monitor();
  const [job]=await store.list('job',w,taaweelId);
  await domain.runJob(w,job.id);
  await news.schedule(w,taaweelId,'');
  assert.equal((await configureDailyNews(store)).site.newsroom.dailyTime,'');
  assert.equal(await newsReadiness(domain),'unavailable');
  assert.equal((await domain.publishDue(new Date('2026-12-22T14:00:00Z'))).published,0);
  await news.schedule(w,taaweelId,'19:00');
  assert.equal((await domain.publishDue(new Date('2026-12-23T14:00:00Z'))).published,0);
});

test('a verified news job with automatic images saves a full-width original cover', async t => {
  const { domain, site, store } = await setup(t);
  await domain.saveSite('workspace', website({
    url: site.url, approvedLinks: [], imageProvider: 'gemini', autoGenerateImages: true
  }), site.id);
  const url = 'https://example.org/media/test-news.webp';
  domain.imageProvider = {
    ready: () => true,
    generate: async options => {
      assert.equal(options.aspectRatio, '16:9');
      assert.equal(options.taaweelCoverTitle, undefined);
      assert.match(options.prompt, /original editorial still life/);
      return { url, usage: { provider: 'gemini' } };
    }
  };
  const queued = await domain.news.queue('workspace', site.id, input);
  await domain.runJob('workspace', queued.id);
  const job = await store.get('job', 'workspace', queued.id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(job.usage.at(-1).stage, 'news cover image');
  const article = await domain.articleDetail('workspace', job.articleId);
  assert.equal(article.content.coverImage.url, url);
  assert.match(article.html, /AI-generated editorial illustration/);
});
