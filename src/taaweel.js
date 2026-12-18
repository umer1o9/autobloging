import chapters from '../assets/taaweel-surahs.json' with {type:'json'};
export const isTaaweel = url => URL.parse(url)?.origin === 'https://taaweel.snapkodex.com';

// The registry describes product capabilities, never private customer data.
const registry = [
  ['/dashboard/numerics','tool','Explore numerical questions manually'],
  ['/dashboard/reports','conversion','Open research reports'],
  ['/dashboard/chats','conversion','Continue with interactive research'],
  ['/dashboard/audits','conversion','Audit your research'],
  ['/dashboard','conversion','Start automated Qur’an research'],
  ['/quran','reader','Read the passage in context'],
  ['/verse','reader','Check a specific verse'],
  ['/search','tool','Find related expressions'],
  ['/ontology','tool','Compare relationships between concepts'],
  ['/concepts','tool','Explore the meaning of a concept'],
  ['/numerical_analysis','tool','Check numerical patterns and counting rules'],
  ['/mizan','tool','Test a numerical claim in Mizan'],
  ['/docs','manual','Follow the documented workflow'],
  ['/papers','paper','Examine the original paper'],
  ['/research','paper','Read the research and its limitations'],
  ['/forum','community','Discuss the question with other readers'],
  ['/insights','commentary','Compare Taaweel’s perspective'],
  ['/blog','article','Continue with a related guide'],
  ['/news','analysis','Read the related news analysis'],
  ['/features','product','Explore research capabilities'],
  ['/disclaimer','manual','Review the limitations']
];
export function classify(url) {
  if (!isTaaweel(url)) return null;
  const value = new URL(url);
  const path = value.pathname.replace(/^\/ur(?=\/)/,'').replace(/\/$/, '');
  if (/%(?:2e|2f|5c|25)/i.test(path) || /\/(?:admin|login|logout|register|account|settings|private|auth|api|edit|delete)(?:\/|$)/i.test(path)) return null;
  const record = registry.find(([prefix]) => path === prefix || path.startsWith(prefix + '/'));
  if (!record) return null;
  const [prefix, role, action] = record;
  const gated = prefix.startsWith('/dashboard');
  if (gated && (path !== prefix || value.search || value.pathname.startsWith('/ur/'))) return null;
  if ([...value.searchParams.keys()].some(key => !['verse','ayah','surah','page'].includes(key) || !/^\d{1,5}$/.test(value.searchParams.get(key)))) return null;
  return { cluster: prefix.slice(1), role, action, gated, nested: prefix !== path };
}
export function capabilities() {
  return registry.map(([path]) => {
    const url = 'https://taaweel.snapkodex.com' + path;
    return { url, ...classify(url) };
  });
}
export function taaweelBulkPage(url) {
  const { pathname, search } = new URL(url);
  return (/^\/(?:ur\/)?quran\//.test(pathname) && (Boolean(search) || /^\/(?:ur\/)?quran\/[^/]+\/\d+\/?$/.test(pathname))) ||
    /^\/numerical_analysis\/wordcounts\/(?:root|lemma)\//.test(pathname);
}
export function taaweelPublic(url) {
  const info = classify(url);
  return !!info && !info.gated;
}
export function taaweelEditorialPage(url) {
  return taaweelPublic(url) && !taaweelBulkPage(url);
}

const families = [
  'qalb heart hearts قلب قلوب', 'sabr patience صبر', 'justice fairness عدل قسط', 'mercy rahma رحمة',
  'knowledge ilm علم', 'wisdom hikmah حكمة', 'mizan numerics counts counting frequency ميزان',
  'ayah ayat verse verses آية آيات', 'tafsir exegesis commentary تفسير', 'hadith ahadith حديث', 'quran quranic قرآن'
];
export function tokens(text) {
  return String(text).normalize('NFKD').toLowerCase().replace(/[\p{M}'’ʾ‘]/gu,'').match(/[\p{L}\d]+/gu) || [];
}
export function expand(text) {
  const words = new Set(tokens(text));
  for (const family of families) {
    const group = tokens(family);
    if (group.some(word => words.has(word))) for (const word of group) words.add(word);
  }
  return [...words].join(' ');
}
const skip = new Set('how what where when why which that these their with from the using use does can and for are about into through guide this our your'.split(' '));
export function similarTitle(title, previous) {
  const terms = value => new Set(tokens(value).filter(t => t.length > 2 && !skip.has(t)));
  const a = terms(title), b = terms(previous);
  if (tokens(title).join(' ') === tokens(previous).join(' ')) return true;
  const intersection = [...a].filter(t => b.has(t)).length;
  return intersection >= 4 && intersection / Math.min(a.size,b.size) >= .85 && intersection / Math.max(a.size,b.size) >= .67;
}
export function linkingPlan(site, knowledge) {
  if (!isTaaweel(site.url)) return [];
  const links = new Map();
  for (const {url, action, gated, role} of capabilities()) {
    if (gated) links.set(url, { url, title: action + ' (sign in)', role, gated });
  }
  for (const page of knowledge?.passages || []) {
    const info = classify(page.url);
    if (!info || info.gated || !page.title || (!knowledge.requestedUrls?.includes(page.url) && page.score < .08)) continue;
    links.set(page.url, { url: page.url, title: page.title.slice(0,160), ...info, context: page.text.slice(0,240) });
  }
  return [...links.values()].filter(link => !site.approvedLinks.some(a => a.url === link.url));
}
export const linkPolicy = 'Use specific contextual anchors in paragraphs. Link exact verses for context, concepts for terms, ontology for relationships, search for discovery, numerics for counting, docs for workflows, papers for original research. Treat Insights and News as perspectives and Forum only as discussion, never factual authority. Prefer deep links over section roots. Use at most one optional gated action, only as a clearly marked sign-in CTA for an appropriate task. Never claim that you accessed private content. Avoid forced promotion, circular links and anchor repetition.';

// Surah order, route slugs and bounds are derived from the project's quran-1.xml snapshot.
// A valid locator is a discovery hint. Fetch the destination before using it as a source.
export function verseUrl(surah,ayah) {
  const chapter=chapters[Number(surah)-1];
  return chapter && Number.isInteger(Number(ayah)) && Number(ayah)>0 && Number(ayah)<=chapter[1]
    ? 'https://taaweel.snapkodex.com/quran/'+chapter[0]+'/'+Number(ayah) : null;
}
export function verseHints(query) {
  const matches=String(query).matchAll(/\b(\d{1,3}):(\d{1,3})\b/g);
  return [...new Set(Array.from(matches,m=>verseUrl(m[1],m[2])).filter(Boolean))].slice(0,3);
}
export function scriptureLocator(url) {
  const match=new URL(url).pathname.match(/^\/(?:ur\/)?quran\/([^/]+)\/(\d+)\/?$/);
  if (!match) return null;
  const index=chapters.findIndex(([name])=>name===match[1])+1;
  return verseUrl(index,match[2]) ? index+':'+Number(match[2]) : null;
}
