import test from 'node:test';
import assert from 'node:assert/strict';
import { testDatabase } from './mysql-helper.js';
import { website,validArticle } from './helpers.js';
import { Domain } from '../src/domain.js';
import { parsePage } from '../src/website-index.js';
import { classify, taaweelPublic, expand, similarTitle, linkingPlan } from '../src/taaweel.js';
import { validateArticle } from '../src/content.js';

const url='https://taaweel.snapkodex.com';
const page=(path,title,link='')=>parsePage(`<title>${title}</title><main><h2>Evidence</h2><p>${(title+' explanatory research and context. ').repeat(8)}</p>${link}</main>`,url+path);
test('Taaweel classifies nested pages and excludes private or ambiguous destinations',()=>{
  for (const path of ['/dashboard','/dashboard/chats','/dashboard/reports','/dashboard/audits','/dashboard/numerics','/dashboard/chats/1','/dashboard/numerics?token=secret','/blog/../dashboard','/forum/account','/login','/papers/%2Fprivate','/forum?key=token']) assert.equal(taaweelPublic(url+path),false,path);
  assert.equal(classify(url+'/dashboard/numerics').role,'tool');
  assert.equal(classify(url+'/ontology/heart').role,'tool');
  assert.equal(classify(url+'/forum/thread/1').role,'community');
  assert.equal(classify(url+'/ur/quran/al-fatihah/1').role,'reader');
  assert.match(expand('قَلْب'),/heart/);
  assert.ok(similarTitle("How to Verify Numerical Patterns in the Qur'an Using Mizan's Counting Rules","How to Verify Numerical Patterns in the Qurʾān Using Mizan’s Counting Rules and Null Models"));
  assert.ok(!similarTitle('How to test numerical evidence','How to find a surah'));
});
test('hybrid lookup ranks and hydrates eligible public documents, records links and preserves workspace boundaries',async t=>{
  const {store}=await testDatabase(t);
  await store.createWorkspace('w','Sandbox');
  const domain=new Domain(store,{ready:false});
  const site=await domain.saveSite('w',website({url,approvedLinks:[]}));
  const engine=domain.knowledge.engine('w',site.id);
  const first=page('/papers/review','Heart and mercy','<a href="/concepts/qalb">Related</a><a href="/dashboard/chats">Private</a>');
  const second=page('/concepts/qalb','Qalb and heart');
  await engine.discover([{url:url+'/quran/al-fatihah/1'},{url:url+'/dashboard'}]);
  assert.equal((await engine.search('fatihah')).length,0);
  await engine.index(first);
  await engine.index(second);
  await engine.index(first);
  const result=await engine.explore('قلب');
  assert.ok(result.passages.some(p=>p.url===second.url));
  assert.equal(result.opportunities.find(o=>o.url===second.url).inbound,1);
  assert.equal(result.groups.reduce((sum,r)=>sum+Number(r.discovered),0),3);
  assert.equal((await domain.knowledge.engine('b',site.id).search('qalb')).length,0);
  assert.ok((await engine.due()).some(row=>row.url.endsWith('fatihah/1')));
  assert.equal((await engine.previous(first.url)).contentHash,first.contentHash);
  const knowledge=await domain.knowledge.context('w',site.id,'heart',{editorial:true,urls:[second.url,url+'/dashboard/reports']});
  assert.deepEqual(knowledge.requestedUrls,[second.url]);
  assert.ok(knowledge.passages.reduce((sum,p)=>sum+p.text.length,0)<12000);
  const links=linkingPlan(site,knowledge);
  const context=links.find(l=>l.url===second.url);
  assert.ok(context);
  const article=validArticle({internalLinks:[context]});
  article.callToAction.url=url+'/dashboard';
  assert.match(validateArticle(article,{...site,approvedLinks:links}).errors.join(' '),/sign-in/);
  article.callToAction.label='Sign in to research';
  article.sections[1].paragraphs[1]+=' '+context.title;
  assert.deepEqual(validateArticle(article,{...site,approvedLinks:links}).errors,[]);
  const topic=await domain.createTopic('w',site.id,{title:'Check the meaning of heart',brief:second.url});
  domain.provider={ready:true,models:{}};
  assert.equal((await domain.startGeneration('w',topic.id)).status,'queued');
  article.references[0].url=url+'/forum/thread/123';
  assert.match(validateArticle(article,{...site,approvedLinks:links}).errors.join(' '),/forum links/);
  await engine.failed(second.url,'Excluded');
  assert.equal((await engine.search('qalb')).some(p=>p.url===second.url),false);
});

test('maintenance fills the extended sitemap index in batches and skips blocked and gated pages',async t=>{
  const {store}=await testDatabase(t);
  await store.createWorkspace('w','Sandbox');
  const domain=new Domain(store,{ready:false});
  const site=await domain.saveSite('w',website({url,approvedLinks:[]}));
  const urls=Array.from({length:230},(_,i)=>url+'/quran/al-baqarah/'+(i+1));
  const sitemap=[...urls,url+'/dashboard/reports',url+'/docs/hidden'];
  const requests=[];
  store.workerActive=true;
  domain.knowledge.wait=async()=>{};
  domain.knowledge.fetch=async link=>{
    requests.push(link);
    const body=link.endsWith('/robots.txt')?'User-agent: *\nDisallow: /docs/hidden':
      link.endsWith('/sitemap.xml')?'<urlset>'+sitemap.map(s=>'<url><loc>'+s+'</loc></url>').join('')+'</urlset>':
      '<title>Sandbox</title><main><p>'+('Public fixture for the worker. ').repeat(8)+'</p></main>';
    return {url:link,headers:{},status:200,type:'text/html',body:Buffer.from(body)};
  };
  await domain.syncWebsites(()=>{});
  const engine=domain.knowledge.engine('w',site.id);
  const stats=async()=> (await engine.explore('')).groups.find(group=>group.cluster==='quran');
  assert.equal(Number((await stats()).discovered),230);
  assert.equal(Number((await stats()).indexed),0);
  // The initial crawl already excluded the blocked manual page.
  assert.equal(Number((await engine.explore('')).groups.find(g=>g.cluster==='docs').failed),1);
  await domain.syncWebsites(()=>{});
  assert.equal(Number((await stats()).indexed),5);
  assert.equal(requests.some(link=>link.includes('/dashboard/') || link.includes('/docs/hidden')),false);
  assert.equal((await domain.knowledge.view('w',site.id)).pages.length,1);
});

test('all verse routes in the saved Taaweel inventory resolve within their chapter bounds without web requests',async t=>{
  const {readFile}=await import('node:fs/promises');
  const {verseHints,scriptureLocator}=await import('../src/taaweel.js');
  const csv=await readFile(new URL('../docs/TAAWEEL_URL_INVENTORY.csv',import.meta.url),'utf8');
  const entries=Array.from(csv.matchAll(/^"(https:\/\/taaweel\.snapkodex\.com\/[^"]*)",/gm),m=>({url:m[1]}));
  const verses=entries.filter(({url})=>/\.com\/quran\/[a-z-]+\/\d+$/.test(url));
  assert.equal(verses.length,6236);
  for (const {url} of verses) assert.equal(verseHints(scriptureLocator(url))[0],url);
  assert.deepEqual(verseHints('1:8 and 115:1'),[]);
  const {store}=await testDatabase(t);
  await store.createWorkspace('w','Inventory test');
  const domain=new Domain(store,{ready:false});
  const site=await domain.saveSite('w',website({url,approvedLinks:[]}));
  const engine=domain.knowledge.engine('w',site.id);
  await engine.discover(entries);
  const result=await engine.explore('49:6');
  assert.ok(result.groups.reduce((n,row)=>n+Number(row.discovered),0)>16000);
  assert.deepEqual(result.passages,[]);
  const target=verseHints('49:6')[0];
  await engine.index(page(new URL(target).pathname,'Synthetic verification test'));
  const results=await engine.explore('49:6');
  assert.equal(results.passages[0].url,target);
  assert.equal(results.opportunities.length,1);
});
