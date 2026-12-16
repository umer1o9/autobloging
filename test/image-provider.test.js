import test from 'node:test';
import assert from 'node:assert/strict';
import { unlink } from 'node:fs/promises';
import sharp from 'sharp';
import { createImageProvider } from '../src/image-provider.js';

const bytes = Buffer.alloc(160, 7).toString('base64');
const env = { ALLOW_PAID_GENERATION: 'true', GEMINI_API_KEY: 'gemini-test', OPENAI_API_KEY: 'openai-test', APP_ORIGIN: 'http://localhost:3210' };
const removeGenerated = async value => unlink(new URL(`../data/media/${new URL(value.url).pathname.split('/').pop()}`, import.meta.url)).catch(() => {});

test('Gemini and OpenAI image adapters preserve model choices and persist generated media', async t => {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return url.includes('googleapis')
      ? Response.json({ interaction: { steps: [{ output: [{ type: 'image', mime_type: 'image/jpeg', data: bytes }] }] } })
      : Response.json({ data: [{ b64_json: bytes }], usage: { input_tokens: 10, output_tokens: 20 } });
  };
  const provider = createImageProvider(env, request);
  const gemini = await provider.generate({ provider: 'gemini', model: 'gemini-3-pro-image', prompt: 'Editorial cover', quality: 'high', aspectRatio: '16:9' });
  const openai = await provider.generate({ provider: 'openai', model: 'gpt-image-2.5-sunburst', prompt: 'Editorial illustration', quality: 'medium', aspectRatio: '3:2' });
  t.after(async () => { await removeGenerated(gemini); await removeGenerated(openai); });
  assert.match(gemini.url, /\/media\/[a-f0-9-]+\.jpg$/); assert.match(openai.url, /\/media\/[a-f0-9-]+\.webp$/);
  assert.equal(calls[0].body.model, 'gemini-3-pro-image'); assert.equal(calls[0].body.response_format.aspect_ratio, '16:9');
  assert.equal(calls[1].body.model, 'gpt-image-2.5-sunburst'); assert.equal(calls[1].body.size, '1536x1024');
});

test('image generation stays disabled until paid generation and a provider key are configured', async () => {
  const provider = createImageProvider({ GEMINI_API_KEY: 'test' }, async () => { throw new Error('must not call'); });
  assert.equal(provider.ready('gemini'), false); assert.equal(provider.ready('openai'), false);
  await assert.rejects(() => provider.generate({ provider: 'gemini', prompt: 'test' }), /not configured/);
});

test('Taaweel cover rasterizes the real title in a separate column and preserves the illustration', async t => {
  const art = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#B2D4EA' } }).png().toBuffer();
  const provider = createImageProvider(env, async () => Response.json({ data: [{ b64_json: art.toString('base64') }] }));
  const request = { provider: 'openai', prompt: 'Fixture', aspectRatio: '1:1' };
  const first = await provider.generate({ ...request, taaweelCoverTitle: 'Tafsīr & taʾwīl <in context>' });
  t.after(() => removeGenerated(first));
  const second = await provider.generate({ ...request, taaweelCoverTitle: 'How Qurʾānic word counts can vary between tools and how to reproduce a search with an exact corpus and clear counting rules' });
  t.after(() => removeGenerated(second));
  const read = image => provider.read(new URL(image.url).pathname.split('/').at(-1));
  const { data, info } = await sharp(await read(first)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1600, 900]);
  const artworkPixel = [...data.subarray((450 * info.width + 1150) * 3, (450 * info.width + 1150) * 3 + 3)];
  assert.ok(artworkPixel.every((value, index) => Math.abs(value - [178, 212, 234][index]) <= 5));
  let titlePixels = 0;
  for (let y = 150; y < 750; y++) for (let x = 88; x < 758; x++) {
    const offset = (y * info.width + x) * 3;
    if (data[offset] < 75 && data[offset + 1] < 65 && data[offset + 2] < 50) titlePixels++;
  }
  assert.ok(titlePixels > 3000);
  assert.notDeepEqual(await read(first), await read(second));
});

test('persistent media directory survives provider recreation and rejects traversal', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'autoblog-media-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settings = { ...env, MEDIA_DIRECTORY: directory };
  const provider = createImageProvider(settings, async () => Response.json({ data: [{ b64_json: bytes }] }));
  const image = await provider.generate({ provider: 'openai', model: 'gpt-image-1', prompt: 'Fixture' });
  const filename = new URL(image.url).pathname.split('/').pop();
  const restarted = createImageProvider(settings);
  assert.equal((await restarted.read(filename)).byteLength, 160);
  await assert.rejects(restarted.read('../.env'), /Invalid media filename/);
});
