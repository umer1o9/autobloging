import { localClock } from './daily.js';
import { isTaaweel, similarTitle, tokens, verseUrl } from './taaweel.js';

export const taaweelId = 'ace51f3f-55a2-4323-ae4c-249f425c56f8';
export const startDate = '2026-12-22';
export const pkt = localClock('Asia/Karachi');
export const feeds = [
  ['https://feeds.bbci.co.uk/news/world/rss.xml','www.bbc.co.uk','World affairs'],
  ['https://www.theguardian.com/world/rss','www.theguardian.com','World affairs'],
  ['https://rss.dw.com/rdf/rss-en-world','www.dw.com','World affairs'],
  ['https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=6311','www.channelnewsasia.com','World affairs'],
  ['https://www.euronews.com/rss?level=theme&name=news','www.euronews.com','World affairs'],
  ['https://feeds.bbci.co.uk/news/science_and_environment/rss.xml','www.bbc.co.uk','Science'],
  ['https://www.theguardian.com/science/rss','www.theguardian.com','Science'],
  ['https://feeds.bbci.co.uk/news/technology/rss.xml','www.bbc.co.uk','Technology and AI']
];

export async function configureDailyNews(store) {
  const [row] = await store.query('SELECT workspace_id FROM websites WHERE id=?',[taaweelId]);
  if (!row) return;
  const workspace = row.workspace_id;
  return store.transaction(async () => {
    const site = await store.get('site',workspace,taaweelId);
    if (!isTaaweel(site?.url) || site.timezone !== 'Asia/Karachi') throw new Error('Unexpected Taaweel site or timezone');
    const room = site.newsroom ||= {};
    if (!room.automatic) {
      room.automatic = { start:startDate };
      room.dailyTime = '19:00';
      room.feeds = [...new Set([...(room.feeds || []), ...feeds.map(f=>f[0])])].slice(0,8);
      room.leads ||= [];
      room.nextScan = 0;
      await store.put('site',workspace,site.id,site);
      await store.audit(workspace,site.id,'news.automatic_enabled',site.id);
    }
    return {site,workspace};
  },workspace);
}

export function enabled(site) {
  return site.id===taaweelId && isTaaweel(site.url) && site.timezone==='Asia/Karachi' &&
    site.newsroom?.automatic?.start===startDate && !!site.newsroom.dailyTime;
}

const common = new Set('amid after before during over into that this with about from more than under says said will could would have been their they news live updates latest world what know first over where next against reports year years'.split(' '));
const terms = title => new Set(tokens(title).filter(t=>t.length>2 && !common.has(t)));
export function candidates(items,at) {
  const fresh = items.filter(item => {
    const age=at-Date.parse(item.date);
    return age>=0 && age<36*3600000 && !/\b(live|opinion|podcast|minute.by.minute|watch|quiz)\b/i.test(item.title) &&
      feeds.some(([url,host])=>item.feed===url && URL.parse(item.url)?.hostname===host);
  }).map(item=>({...item,terms:terms(item.title)}));
  const pairs=[];
  for (const [i,a] of fresh.entries()) for (const b of fresh.slice(i+1)) {
    if (new URL(a.url).hostname===new URL(b.url).hostname) continue;
    const shared=[...a.terms].filter(word=>b.terms.has(word));
    if (shared.length<2 || !shared.some(word=>word.length>=4)) continue;
    const score=shared.length + 2*shared.length/(a.terms.size+b.terms.size) - (at-Math.min(Date.parse(a.date),Date.parse(b.date)))/86400000;
    pairs.push({a,b,score});
  }
  return pairs.sort((a,b)=>b.score-a.score);
}

export function chooseStory(site, jobs, topics, at) {
  const day=pkt(at).slice(0,10);
  const attempts=jobs.filter(j=>j.newsDay===day);
  if (attempts.length>=4 || attempts.some(j=>j.status!=='failed')) return;
  const used=new Set(jobs.filter(j=>j.news).flatMap(j=>(j.sources||[]).filter(s=>s.kind==='report').map(s=>s.url)));
  const pair=candidates(site.newsroom.items||[],at).find(({a,b})=>
    !used.has(a.url) && !used.has(b.url) && !topics.some(t=>similarTitle(t.title,a.title)||similarTitle(t.title,b.title)));
  if (!pair) return;
  const {a,b}=pair;
  const desk=feeds.find(f=>f[0]===a.feed)[2];
  // An editorial lens on checking reports, never evidence for the event itself.
  const sources=['report | '+a.url,'report | '+b.url,
    'quran | '+verseUrl(49,6)+' | 49:6 Pickthall',
    'tafsir | https://quran.com/49:6/tafsirs/en-tafisr-ibn-kathir | Ibn Kathir (Abridged), Al-Hujurat 49:6'];
  return { title:a.title,desk,sources:sources.join('\n') };
}

export function automaticRelease(article,site,at) {
  const clock=pkt(at);
  return enabled(site) && !site.generationPaused && !site.publicationPaused &&
    clock.slice(0,10)>=startDate && clock.slice(11)>=site.newsroom.dailyTime &&
    article.news?.day===clock.slice(0,10) && article.news.finalCheck===true &&
    article.approvalMethod==='automated-news-checks' && article.automaticRevision===article.revision && article.revision===1;
}

// Public monitoring returns a coarse state only. No site settings, drafts, balances or provider data.
export async function newsReadiness(domain,at=new Date()) {
  const [row]=await domain.store.query('SELECT workspace_id FROM websites WHERE id=?',[taaweelId]);
  if (!row) return 'unavailable';
  const site=await domain.store.get('site',row.workspace_id,taaweelId);
  if (!site || !enabled(site) || site.newsroom.dailyTime!=='19:00' || site.generationPaused ||
      site.publicationPaused || !domain.provider.ready || !domain.provider.newsCall) return 'unavailable';
  const room=site.newsroom;
  if (!room.checkedAt || !(at-Date.parse(room.checkedAt)<2*3600000)) return 'waiting_for_scan';
  if (!room.items?.length || !candidates(room.items,at).length) return 'waiting_for_reports';
  if (room.preparedDay!==pkt(at).slice(0,10) && (!site.jobBudgetCents ||
      await domain.reserved(row.workspace_id,site.id)+site.jobBudgetCents>site.monthlyBudgetCents)) return 'unavailable';
  return 'ready';
}
