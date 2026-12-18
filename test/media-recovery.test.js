import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { testDatabase } from './mysql-helper.js';
import { Domain } from '../src/domain.js';
import { website, validArticle } from './helpers.js';
import { createImageProvider } from '../src/image-provider.js';
import { currentOrigin, mediaDirectory, previousMediaDirectory, recoverMedia } from '../src/media-recovery.js';

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'autoblog-media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a new deployment can serve a generated file with the original deployment removed', async t => {
  const { store } = await testDatabase(t);
  const bytes = randomBytes(1100000);
  const env = { APP_ORIGIN: currentOrigin, MEDIA_DIRECTORY: await temp(t), ALLOW_PAID_GENERATION: 'true', OPENAI_API_KEY: 'fixture' };
  const provider = createImageProvider(env, async () => Response.json({ data: [{ b64_json: bytes.toString('base64') }] }), store);
  const { url } = await provider.generate({ provider: 'openai', prompt: 'fixture' });
  const name = url.split('/').pop();
  await rm(join(env.MEDIA_DIRECTORY, name));
  const fresh = createImageProvider({ MEDIA_DIRECTORY: await temp(t) }, fetch, store);
  assert.deepEqual(await fresh.read(name), bytes);
  await assert.rejects(store.saveMedia(name, Buffer.from('replacement')), { code: 'ER_DUP_ENTRY' });
  assert.deepEqual(await fresh.read(name), bytes);
});

test('recovery only updates verified local images, preserves external URLs and is repeatable', async t => {
  const { store } = await testDatabase(t);
  const folder = await temp(t);
  const name = randomUUID() + '.webp', bad = randomUUID() + '.jpg';
  const bytes = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'green' } }).webp().toBuffer();
  await writeFile(join(folder, name), bytes);
  await writeFile(join(folder, bad), 'invalid');
  await store.createWorkspace('w','Test');
  const domain = new Domain(store, {});
  const site = await domain.saveSite('w', website());
  const topic = await domain.createTopic('w', site.id, { title: 'Article recovery test' });
  const draft = await domain.createDraft('w', topic.id);
  const old = 'https://autoblogging.snaprytr.com/media/';
  draft.content = validArticle({ coverImage: { url: old + name } });
  const refs = [old + name, old + bad, old + randomUUID() + '.jpg', 'https://example.org/media/' + name];
  refs.forEach((url,i) => { draft.content.sections[i].image = { url }; });
  await store.put('article','w',site.id,draft);
  assert.deepEqual(await recoverMedia(store, [folder]), { saved: 1, missing: 2, updated: 2 });
  const result = await store.get('article','w',draft.id);
  assert.equal(result.content.coverImage.url,currentOrigin + '/media/' + name);
  assert.deepEqual(result.content.sections.map(s => s.image.url),[result.content.coverImage.url,...refs.slice(1)]);
  assert.deepEqual(await store.readMedia(name), bytes);
  assert.deepEqual(await recoverMedia(store, []), { saved: 1, missing: 2, updated: 0 });
});

test('the migrated app and cron resolve the old Hostinger setting to the current persistent directory', () => {
  const old = '/home/u664454343/domains/autoblogging.snaprytr.com/hbuilds/media';
  const current = old.replace('snaprytr', 'snapkodex');
  assert.equal(previousMediaDirectory(current), old);
  assert.equal(previousMediaDirectory("/custom/media"), null);
  assert.equal(mediaDirectory({ MEDIA_DIRECTORY: old }, '/tmp/test'), current);
  assert.equal(mediaDirectory({}, current.replace('/media','/current/nodejs/data/media')), current);
  assert.equal(mediaDirectory({ MEDIA_DIRECTORY: '/custom/media' }, '/tmp/test'), '/custom/media');
  assert.equal(mediaDirectory({}, '/local/media'), '/local/media');
});
