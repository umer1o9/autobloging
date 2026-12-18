import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

export const currentOrigin = 'https://autoblogging.snapkodex.com';
const oldOrigin = 'https://autoblogging.snaprytr.com';
const generated = /^\/media\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(?:webp|png|jpg|jpeg))$/;

// Hostinger moved the persistent directory with the domain, but retained the old environment value.
const domainRoot = '/home/u664454343/domains';
const mediaPath = origin => join(domainRoot, new URL(origin).hostname, 'hbuilds/media');

export function mediaDirectory(env, fallback) {
  const configured = env.MEDIA_DIRECTORY && resolve(env.MEDIA_DIRECTORY);
  if (configured === mediaPath(oldOrigin)) return mediaPath(currentOrigin);
  if (!configured && fallback.startsWith(join(domainRoot, new URL(currentOrigin).hostname) + '/')) return mediaPath(currentOrigin);
  return configured || fallback;
}

export function previousMediaDirectory(active) {
  return active === mediaPath(currentOrigin) ? mediaPath(oldOrigin) : null;
}

async function mediaFolders() {
  const folders = new Set([fileURLToPath(new URL('../data/media/', import.meta.url))]);
  if (process.env.MEDIA_DIRECTORY) folders.add(resolve(process.env.MEDIA_DIRECTORY));
  for (const origin of [currentOrigin, oldOrigin]) {
    const root = join(domainRoot, new URL(origin).hostname);
    const builds = join(root, 'hbuilds');
    folders.add(join(root, 'media'));
    folders.add(join(builds, 'media'));
    folders.add(join(builds, 'current/nodejs/data/media'));
    for (const parent of [join(builds, 'versions'), join(builds, 'releases')]) {
      const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isDirectory()) folders.add(join(parent, entry.name, 'nodejs/data/media'));
      }
    }
  }
  return [...folders];
}

function images(content) {
  return [content?.coverImage, ...(content?.sections || []).map(section => section?.image)]
    .filter(image => typeof image?.url === 'string');
}

function filenameOf(image) {
  const url = URL.parse(image.url);
  if (!url || ![currentOrigin, oldOrigin].includes(url.origin) || url.username || url.password) return;
  return generated.exec(url.pathname)?.[1];
}

async function restoreFile(store, folders, filename) {
  if ((await store.query('SELECT 1 FROM generated_media WHERE filename=? LIMIT 1', [filename])).length) return true;
  for (const folder of folders) {
    const path = join(folder, filename);
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile() || !info.size || info.size > 25 * 1024 * 1024) continue;
    const data = await readFile(path).catch(() => null);
    if (!data) continue;
    const metadata = await sharp(data).metadata().catch(() => null);
    if (!metadata || metadata.format !== filename.split('.').pop().replace(/^jpg$/, 'jpeg')) continue;
    try { await store.saveMedia(filename, data); }
    catch (error) { if (error.code !== 'ER_DUP_ENTRY') throw error; }
    return true;
  }
  return false;
}

// Read only matching generated filenames. Never replace a stored image or unrelated URL.
export async function recoverMedia(store, folders) {
  folders ??= await mediaFolders();
  const available = new Map();
  let updated = 0;
  const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
  const rows = await store.query("SELECT id,workspace_id,payload FROM articles WHERE payload LIKE '%autoblogging.snap%'");
  for (const row of rows) {
    const refs = images(parse(row.payload).content);
    for (const image of refs) {
      const name = filenameOf(image);
      if (name && !available.has(name)) available.set(name, await restoreFile(store, folders, name));
    }
    const needsUpdate = image => image.url.startsWith(oldOrigin + '/') && available.get(filenameOf(image));
    if (!refs.some(needsUpdate)) continue;
    await store.transaction(async () => {
      const [live] = await store.query('SELECT payload FROM articles WHERE id=? AND workspace_id=? FOR UPDATE', [row.id, row.workspace_id]);
      if (!live) return;
      const article = parse(live.payload);
      const changes = images(article.content).filter(needsUpdate);
      if (!changes.length) return;
      for (const image of changes) image.url = currentOrigin + image.url.slice(oldOrigin.length);
      await store.query('UPDATE articles SET payload=? WHERE id=? AND workspace_id=?', [JSON.stringify(article), row.id, row.workspace_id]);
      updated += changes.length;
    }, row.workspace_id);
  }
  const saved = [...available.values()].filter(Boolean).length;
  return { saved, missing: available.size - saved, updated };
}
