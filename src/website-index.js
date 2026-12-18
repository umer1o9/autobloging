import { load, loadBuffer } from 'cheerio';
import { createHash } from 'node:crypto';
import { crawlUrl } from './website-fetch.js';
const tidy = value => String(value || '').replace(/\s+/g, ' ').trim();
const stops = new Set('the and for with that this from your you are our have will was not can into how what when where which their they its www https com'.split(' '));
export function vector(text) {
  const result = {};
  for (const token of String(text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []) {
    if (stops.has(token)) continue;
    const feature = createHash('sha256').update(token).digest().readUInt16BE(0) % 4096;
    result[feature] = (result[feature] || 0) + 1;
  }
  for (const key of Object.keys(result)) result[key] = 1 + Math.log(result[key]);
  const norm = Math.hypot(...Object.values(result));
  for (const key of Object.keys(result)) result[key] /= norm;
  return result;
}
export function retrieve(pages, query, maxChars = 12000) {
  const q = vector(query), ranked = [];
  const terms = new Set(String(query).toLowerCase().split(/\s+/).filter(t=>!stops.has(t)));
  for (const page of pages) for (const chunk of page.chunks || []) {
    const exact = page.locator && terms.has(page.locator);
    const conceptScore = page.concepts?.length
      ? page.concepts.filter(t=>terms.has(t)).length / Math.sqrt(Math.max(1,terms.size)*page.concepts.length) : 0;
    const score = (exact ? 1 : 0) + .4 * conceptScore + Object.entries(q).reduce((sum, [key, value]) => sum + value * (chunk.vector[key] || 0), 0);
    ranked.push({ url: page.url, title: page.title, fetchedAt: page.fetchedAt, text: chunk.text, score });
  }
  ranked.sort((a,b) => b.score - a.score || a.url.localeCompare(b.url));
  const selected = [], counts = new Map(); let used = 0;
  for (const entry of ranked) {
    if (selected.length >= 8) break;
    if ((counts.get(entry.url) || 0) >= 2 || (entry.score <= 0 && selected.length >= 2)) continue;
    const text = entry.text.slice(0, maxChars - used - 300);
    if (text.length < 80) { if (maxChars-used<380) break; continue; }
    selected.push({ ...entry, text, score: Number(entry.score.toFixed(4)) }); used += text.length + 300;
    counts.set(entry.url, (counts.get(entry.url) || 0) + 1);
  }
  return selected;
}
export function parsePage(body, url, fetchedAt = new Date().toISOString(), previous) {
  const $ = Buffer.isBuffer(body) ? loadBuffer(body) : load(body);
  const title = tidy($('title').first().text()).slice(0,300), description = tidy($('meta[name="description"]').attr('content')).slice(0,2000);
  const robots = tidy($('meta[name="robots"]').attr('content'));
  const canonical = crawlUrl($('link[rel="canonical"]').attr('href'), url);
  const links = [], seen = new Set();
  $('a[href]').each((_, node) => { const href = crawlUrl($(node).attr('href'), url); if (href && !seen.has(href) && links.length < 500) { links.push({ url: href, title: tidy($(node).text()).slice(0,200) }); seen.add(href); } });
  const images = $('img[src]').toArray().slice(0,50).map(node => ({ url: (() => { try { const value = new URL($(node).attr('src'), url); return /^https?:$/.test(value.protocol) ? value.href : ''; } catch { return ''; } })(), alt: tidy($(node).attr('alt')).slice(0,300) }));
  const structuredData = $('script[type="application/ld+json"]').toArray().slice(0,8).map(node => { try { const text = $(node).text(); return text.length < 15000 ? JSON.parse(text) : null; } catch { return null; } }).filter(Boolean);
  $('script,style,noscript,template,iframe,form,svg,[hidden],[aria-hidden="true"]').remove();
  const root = $('main').first().length ? $('main').first() : $('article').first().length ? $('article').first() : $('body');
  const headings = root.find('h1,h2,h3,h4,h5,h6').toArray().map(node => ({ level: Number(node.tagName[1]), text: tidy($(node).text()).slice(0,500) })).filter(heading => heading.text).slice(0,100);
  const blocks = [];
  root.find('h1,h2,h3,h4,h5,h6,p,li,pre,tr,blockquote').each((_,node) => {
    if ($(node).parents('li,pre,blockquote').length) return;
    const text = tidy($(node).text()); if (!text) return;
    blocks.push(/^h[1-6]$/.test(node.tagName) ? `${'#'.repeat(Number(node.tagName[1]))} ${text}` : node.tagName === 'li' ? `- ${text}` : text);
  });
  const fullText = blocks.join('\n\n') || tidy(root.text());
  const text = fullText.slice(0,60000);
  const markdown = `# ${title || url}\n\nURL: ${url}\nFetched: ${fetchedAt}\nCanonical: ${canonical || ''}\nDescription: ${description}\n\n${text}\n\n## Website links\n\n${links.map(link => `- ${link.title || link.url}: ${link.url}`).join('\n')}`;
  const contentHash = createHash('sha256').update(`${title}\n${description}\n${text}`).digest('hex');
  const unchanged = previous?.contentHash === contentHash;
  const chunks = unchanged ? previous.chunks : [];
  for (let offset = 0; !unchanged && offset < text.length && chunks.length < 40; offset += 1600) {
    const part = text.slice(offset, offset + 2000);
    chunks.push({ text: part, vector: vector(`${title} ${description} ${part}`) });
  }
  return { url, title, description, canonical, robots, headings, links, images, structuredData, markdown, chunks, fetchedAt, contentHash, textLength: text.length, truncated: fullText.length > text.length };
}

export function suggestWebsiteSettings(body, url) {
  const $ = Buffer.isBuffer(body) ? loadBuffer(body) : load(body);
  const meta = (attribute, value) => tidy($(`meta[${attribute}="${value}"]`).first().attr('content'));
  const description = meta('name', 'description') || meta('property', 'og:description');
  const headings = $('h1,h2').toArray().slice(0, 12).map(node => tidy($(node).text()));
  const positioning = description || headings[0] || tidy($('title').first().text());
  const audience = meta('name', 'audience') || [description, ...headings].map(text =>
    text.match(/\b(?:built|designed|made|created|solutions|services|software) for ([^.!?\n]{5,150})/i)?.[1]
  ).find(text => /\b(?:teams?|developers?|engineers?|founders?|owners?|leaders?|business(?:es)?|companies|customers?|people|students?|agencies|professionals?)\b/i.test(text || ''));
  const offerings = description.match(/\b(?:software house|agency|consultancy|studio) for ([^.!?\n]{5,180})/i)?.[1];
  const technical = /\b(developers?|engineering|software|api|technical|infrastructure|devops)\b/i.test([description, ...headings].join(' '));
  const theme = meta('name', 'theme-color');
  const accent = /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(theme) ? ` Use ${theme} as an accent where it has enough contrast.` : '';
  const links = new Map();
  const fragmentIds = new Set($('[id]').toArray().map(node => $(node).attr('id')));
  const servicePattern = /(?:^|[\s/#_-])(?:services?|solutions?|products?|offerings?|capabilities)(?:$|[\s/#_-])/i;
  const origin = new URL(url).origin;
  $('a[href]').each((_, node) => {
    const anchor = $(node);
    const raw = anchor.attr('href');
    const href = crawlUrl(raw, url);
    if (!href || href.includes('|')) return;
    const link = new URL(href);
    const fragment = new URL(raw, url).hash;
    const title = tidy(anchor.find('b,strong,h2,h3').first().text() || anchor.text() || anchor.attr('aria-label')).replaceAll('|', '–').slice(0, 200);
    if (!title || /^(?:read more|learn more|view more|click here|skip to content)$/i.test(title) ||
      /\/(?:login|logout|admin|account|cart|checkout|privacy|terms)(?:\/|$)|\.(?:pdf|jpg|png|webp|zip)$/i.test(link.pathname)) return;
    if (fragment && href === url && fragmentIds.has(fragment.slice(1))) link.hash = fragment;
    const service = servicePattern.test(link.pathname + link.hash) ||
      (link.pathname !== '/' && servicePattern.test(title));
    if (!links.has(link.href)) links.set(link.href, { url: link.href, title, service });
  });
  const home = `${origin}/`;
  if (url === home && !links.has(home)) links.set(home, { url: home, title: 'Home', service: false });
  const depth = link => new URL(link.url).pathname.split('/').filter(Boolean).length;
  const ordered = [...links.values()].sort((a, b) =>
    Number(Boolean(new URL(a.url).hash)) - Number(Boolean(new URL(b.url).hash)) || depth(a) - depth(b));
  const services = ordered.filter(link => link.service);
  const supporting = ordered.filter(link => !link.service && link.url !== home);
  const approvedLinks = [...services.slice(0, 3), ...supporting.slice(0, 2), ...services.slice(3), ...supporting.slice(2)];
  if (links.has(home)) approvedLinks.push(links.get(home));
  return {
    audience: (audience || (offerings ? `Teams looking for help with ${offerings}.` :
      positioning ? `Readers exploring the website’s offerings. Website positioning: ${positioning}` : '')).slice(0, 500),
    brandVoice: positioning ? (technical
      ? 'Write clearly and precisely for technical readers. Explain specialized terms, use practical examples, and support claims with evidence.'
      : 'Use a clear, approachable voice. Explain the benefits in plain language and use specific, practical examples grounded in the website’s offerings.') : '',
    imageStyle: technical
      ? `Use clean editorial illustrations and diagrams that show the process or technical concept. Keep layouts uncluttered and use short, legible labels.${accent}`
      : `Use clean editorial imagery that illustrates the article’s subject. Keep compositions focused on one idea and avoid decorative text.${accent}`,
    approvedLinks: approvedLinks.slice(0, 5),
  };
}
