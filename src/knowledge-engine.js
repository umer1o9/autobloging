import { createHash } from 'node:crypto';
import { capabilities, classify, expand, similarTitle, taaweelBulkPage, taaweelPublic, tokens, verseHints, scriptureLocator } from './taaweel.js';
import { retrieve } from './website-index.js';
import { crawlUrl } from './website-fetch.js';

const digest = url => createHash('sha256').update(url).digest();
const read = v => typeof v === 'string' ? JSON.parse(v) : v;
const day = 86400000;
const recent = () => Date.now() - 30 * day;
const prompts = {
  paper: 'Explain how a reader can test one finding and what the evidence leaves open',
  tool: 'Build a worked example that compares two results and explains the difference',
  manual: 'Answer a concrete troubleshooting question with a reproducible walkthrough',
  reader: 'Compare usage in context with a named translation and tafsir',
  community: 'Investigate a recurring question using independent evidence, without quoting users',
  commentary: 'Check the original claim and evaluate an alternative explanation',
  article: 'Extend the article with a different question or a new application',
  analysis: 'Turn one unresolved issue into an evergreen explainer'
};
export class KnowledgeEngine {
  constructor(store, workspace, site) {
    this.store = store;
    this.keys = [workspace, site];
  }
  query(sql, args = []) { return this.store.query(sql, [...this.keys, ...args]); }

  // Keep the large sitemap outside the hot sync checkpoint. URL-only records cannot be cited.
  async discover(entries) {
    const rows = new Map();
    for (const entry of entries) {
      const url = crawlUrl(entry.url,'https://taaweel.snapkodex.com/');
      if (!url || !taaweelPublic(url)) continue;
      const info = classify(url);
      const modified = Number.isFinite(Date.parse(entry.modified)) ? new Date(entry.modified).toISOString() : null;
      rows.set(url, [...this.keys, digest(url), url, info.cluster, taaweelBulkPage(url) ? 2 : 1, modified]);
    }
    const values = [...rows.values()];
    for (let i = 0; i < values.length; i += 200) {
      const slice = values.slice(i, i+200);
      await this.store.query(`INSERT INTO knowledge_index (workspace_id,site_id,digest,url,cluster,priority,modified)
        VALUES ${slice.map(() => '(?,?,?,?,?,?,?)').join(',')}
        ON DUPLICATE KEY UPDATE due_at=IF(VALUES(modified)>COALESCE(modified,''),0,due_at),
        modified=COALESCE(VALUES(modified),modified)`, slice.flat());
    }
  }
  async previous(url) {
    const [row] = await this.query('SELECT document FROM knowledge_index WHERE workspace_id=? AND site_id=? AND digest=?',[digest(url)]);
    return read(row?.document);
  }
  async hasDocuments() {
    const rows = await this.query('SELECT 1 FROM knowledge_index WHERE workspace_id=? AND site_id=? AND checked_at>=? AND document IS NOT NULL LIMIT 1',[recent()]);
    return rows.length>0;
  }
  async index(page) {
    if (!taaweelPublic(page.url)) return;
    const outbound = [...new Set(page.links.map(l => l.url).filter(url => url !== page.url && taaweelPublic(url)))];
    await this.discover([{url:page.url}, ...outbound.map(url => ({url}))]);
    const source = digest(page.url);
    // Use linked ontology labels as a small, site-specific concept vector. Keep
    // labels out of the quoted passages so navigation text is never evidence.
    const labels = page.links.filter(link=>['concepts','ontology'].includes(classify(link.url)?.cluster))
      .map(link=>link.title).slice(0,20);
    const concepts=expand([page.title,...page.headings.slice(0,6).map(h=>h.text),...labels].join(' ')).split(' ').filter(t=>t.length>=3).slice(0,80);
    const body = tokens([...concepts,page.title,page.description,...page.headings.map(h => h.text),...page.chunks.map(c=>c.text)].join(' ')).join(' ');
    const document = { ...page, concepts, locator: scriptureLocator(page.url), markdown: undefined, images: undefined, structuredData: undefined, links: undefined };
    await this.store.transaction(async () => {
      await this.store.query(`UPDATE knowledge_index SET document=?,body=?,checked_at=?,due_at=?,last_error=NULL
        WHERE workspace_id=? AND site_id=? AND digest=?`,
        [JSON.stringify(document),body,Date.now(),Date.now()+(taaweelBulkPage(page.url)?21:7)*day,...this.keys,source]);
      await this.query('DELETE FROM knowledge_edges WHERE workspace_id=? AND site_id=? AND source_hash=?',[source]);
      if (outbound.length) await this.store.query(`INSERT INTO knowledge_edges (workspace_id,site_id,source_hash,target_hash)
        VALUES ${outbound.map(()=>'(?,?,?,?)').join(',')}`,outbound.flatMap(url=>[...this.keys,source,digest(url)]));
    }, this.keys[0]);
  }
  async due(limit=5) {
    return this.query(`SELECT url FROM knowledge_index WHERE workspace_id=? AND site_id=? AND due_at<=?
      ORDER BY priority,due_at,digest LIMIT ${limit}`,[Date.now()]);
  }
  async failed(url, message) {
    await this.store.query(`UPDATE knowledge_index SET last_error=?,due_at=?,body=NULL,document=NULL
      WHERE workspace_id=? AND site_id=? AND digest=?`,[message.slice(0,300),Date.now()+day,...this.keys,digest(url)]);
  }
  async search(query, urls=[]) {
    urls = [...new Set([...urls,...verseHints(query)])];
    const terms = expand(query).split(' ').filter(t=>t.length>=3).slice(0,60).join(' ');
    const where = 'workspace_id=? AND site_id=? AND checked_at>=? AND document IS NOT NULL';
    const rows = terms ? await this.store.query(`SELECT digest, MATCH(body) AGAINST (?) AS score FROM knowledge_index
      WHERE ${where} AND MATCH(body) AGAINST (?) ORDER BY score DESC LIMIT 20`,[terms,...this.keys,recent(),terms]) : [];
    const hashes = [...urls.filter(taaweelPublic).slice(0,3).map(digest), ...rows.map(r=>r.digest)];
    if (hashes.length) {
      const related = await this.query(`SELECT DISTINCT target_hash FROM knowledge_edges WHERE workspace_id=? AND site_id=? AND source_hash IN (${hashes.slice(0,4).map(()=>'?')}) LIMIT 8`,hashes.slice(0,4));
      hashes.push(...related.map(row=>row.target_hash));
    }
    if (!hashes.length) return [];
    const docs = await this.query(`SELECT document FROM knowledge_index WHERE ${where} AND digest IN (${hashes.map(()=>'?')})`,[recent(),...hashes]);
    return docs.map(row=>read(row.document)).filter(p => taaweelPublic(p.url));
  }
  async opportunities(limit=36) {
    // Sample by section so a long list of verse URLs cannot crowd out papers or tools.
    const rows = await this.query(`WITH ranked AS (
      SELECT digest,cluster, ROW_NUMBER() OVER (PARTITION BY cluster ORDER BY priority,checked_at DESC,digest) AS position_in_cluster
      FROM knowledge_index WHERE workspace_id=? AND site_id=? AND checked_at>=? AND document IS NOT NULL
    ) SELECT k.url,k.cluster,JSON_UNQUOTE(JSON_EXTRACT(k.document,'$.title')) AS title,
      JSON_EXTRACT(k.document,'$.headings') AS headings,
      (SELECT COUNT(*) FROM knowledge_edges e WHERE e.workspace_id=k.workspace_id AND e.site_id=k.site_id AND e.target_hash=k.digest) AS inbound
      FROM ranked r JOIN knowledge_index k ON k.workspace_id=? AND k.site_id=? AND k.digest=r.digest
      WHERE r.position_in_cluster<=8 ORDER BY r.position_in_cluster,inbound,k.url LIMIT ${limit}`,[recent(),...this.keys]);
    return rows.filter(r=>taaweelPublic(r.url)).map(r=>{
      const info=classify(r.url);
      return { url:r.url, title:r.title, cluster:r.cluster, role:info.role, inbound:Number(r.inbound),
        headings:read(r.headings).slice(0,3).map(h=>h.text.slice(0,90)), angle: prompts[info.role] || 'Explain this capability with a concrete task' };
    });
  }
  async explore(query) {
    const groups = await this.store.query(`SELECT cluster,COUNT(*) AS discovered,SUM(checked_at>=? AND document IS NOT NULL) AS indexed,
      SUM(last_error IS NOT NULL) AS failed FROM knowledge_index WHERE workspace_id=? AND site_id=? GROUP BY cluster ORDER BY cluster`,[recent(),...this.keys]);
    const opportunities = await this.opportunities();
    const titles = await this.query("SELECT JSON_UNQUOTE(JSON_EXTRACT(payload,'$.content.title')) AS title FROM articles WHERE workspace_id=? AND site_id=? ORDER BY created_at DESC LIMIT 500");
    return { groups, capabilities:capabilities(), opportunities:opportunities.map(o=>({...o,covered:titles.some(t=>similarTitle(o.title,t.title))})),
      passages:query ? retrieve(await this.search(query),query+' '+expand(query)) : [] };
  }
}
