import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import profile from '../assets/taaweel.json' with { type: 'json' };

const id = 'ace51f3f-55a2-4323-ae4c-249f425c56f8';
const revision = 'taaweel-2026-12-17';

export async function importTaaweel(store, knowledge) {
  const [row] = await store.query('SELECT workspace_id FROM websites WHERE id=?', [id]);
  if (!row) return false;
  const workspace = row.workspace_id;
  return store.transaction(async () => {
    const site = await store.get('site', workspace, id);
    if (!site || new URL(site.url).href !== 'https://taaweel.snapkodex.com/') return false;
    const keys = [workspace, id, revision];
    if ((await store.query('SELECT 1 FROM editorial_imports WHERE workspace_id=? AND site_id=? AND revision=?', keys)).length) return false;
    const csv = await readFile(new URL('../docs/TAAWEEL_URL_INVENTORY.csv', import.meta.url));
    const { audience, brandVoice, approvedLinks, imageGeneration } = site;
    await store.query('INSERT INTO editorial_imports (workspace_id,site_id,revision,previous_settings,inventory_gzip) VALUES (?,?,?,?,?)',
      [...keys, JSON.stringify({ audience, brandVoice, approvedLinks, style: imageGeneration?.style }), gzipSync(csv)]);
    const { style, ...fields } = profile;
    const updated = { ...site, ...fields, imageGeneration: { ...imageGeneration, style } };
    await store.put('site', workspace, id, updated);
    await knowledge.queue(workspace, updated);
    await store.audit(workspace, id, 'website.taaweel.imported', id);
    return true;
  }, workspace);
}
