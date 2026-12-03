import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { relayCredentials } from './relay-credentials.js';

export const relayPlatforms = ['facebook', 'linkedin'];
const accountId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const timeout = { timeout: 15000 };
const validApiKey = value => typeof value === 'string' && value.length <= 256 && /^smm_[A-Za-z0-9_-]+$/.test(value);

export function createRelay(env = process.env, request = fetch, store) {
  const endpoint = URL.parse(env.RELAY_MCP_URL || 'https://smm.snapkodex.com/mcp');
  const validEndpoint = endpoint?.protocol === 'https:' && !endpoint.username && !endpoint.password && !endpoint.hash && !endpoint.search;
  let keys = {};
  try { keys = JSON.parse(env.RELAY_WORKSPACE_KEYS || '{}'); } catch { /* Fail closed on invalid configuration. */ }
  const credentials = store && relayCredentials(store, env);
  const keyFor = async workspace => {
    if (!validEndpoint || !accountId.test(workspace)) return '';
    const saved = await credentials?.read(workspace);
    const key = saved ?? keys?.[workspace] ?? (workspace === env.RELAY_WORKSPACE_ID ? env.RELAY_API_KEY : '');
    return validApiKey(key) ? key : '';
  };
  const fingerprint = (workspace, target, key) => key && target
    ? createHash('sha256').update(JSON.stringify([workspace, endpoint.href, key, target])).digest('hex')
    : '';

  async function call(key, name, args = {}) {
    if (!validEndpoint || !key) throw new Error('Relay is not configured for this workspace.');
    const client = new Client({ name: 'autoblog-studio', version: '0.2.0' });
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: 'Bearer ' + key }, redirect: 'error' },
      fetch: (url, init) => request(url, { ...init, signal: init?.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(timeout.timeout)]) : AbortSignal.timeout(timeout.timeout) }),
    });
    try {
      await client.connect(transport, timeout);
      const result = await client.callTool({ name, arguments: args }, undefined, timeout);
      const data = JSON.parse(result.content.find(item => item.type === 'text')?.text);
      if (result.isError) {
        const busy = data?.error === 'Publishing is busy. Try the same request again shortly.';
        throw Object.assign(new Error(busy ? 'Relay is busy.' : 'Relay rejected the request. Check Relay History and the destination connection.'), { relayRejected: !busy, relayBusy: busy });
      }
      return data;
    } finally {
      await client.close();
    }
  }

  async function accounts(key) {
    const result = await call(key, 'list_accounts');
    if (!Array.isArray(result)) throw new Error('Invalid Relay account list.');
    return result.filter(item => typeof item?.id === 'string' && accountId.test(item.id) &&
      relayPlatforms.includes(item.provider) && typeof item.label === 'string')
      .map(({ id, provider, label }) => ({ id, provider, label: label.slice(0, 160) }));
  }

  return {
    configured: async workspace => Boolean(await keyFor(workspace)),
    fingerprint: async (workspace, target) => fingerprint(workspace, target, await keyFor(workspace)),
    accounts: async workspace => accounts(await keyFor(workspace)),
    async connect(workspace, value) {
      const key = typeof value === 'string' ? value.trim() : '';
      if (!validApiKey(key)) throw Object.assign(new Error('Enter a valid Relay API key.'), { status: 400 });
      let verified;
      try { verified = await accounts(key); }
      catch (error) {
        const invalid = [401, 403].includes(error.code);
        throw Object.assign(new Error(invalid ? 'Relay rejected this API key.' : 'Could not verify the key with Relay. Try again.'), { status: invalid ? 400 : 502 });
      }
      try { await credentials.save(workspace, key); }
      catch { throw Object.assign(new Error('Could not save the Relay key on the server.'), { status: 500 }); }
      return verified;
    },
    async publish(workspace, args, expectedFingerprint) {
      const key = await keyFor(workspace);
      if (!key || fingerprint(workspace, args.targets[0], key) !== expectedFingerprint) {
        throw Object.assign(new Error('The Relay key changed before publishing. Review the post before sending.'), { relayCredentialChanged: true });
      }
      return call(key, 'publish_post', args);
    },
    async findPost(workspace, id, target, expectedFingerprint) {
      const key = await keyFor(workspace);
      if (!key || fingerprint(workspace, target, key) !== expectedFingerprint) return undefined;
      const posts = await call(key, 'list_posts');
      if (!Array.isArray(posts)) throw new Error('Invalid Relay post history.');
      return posts.find(post => post?.id === id);
    },
  };
}

export function relayPostUrl(platform, detail) {
  const permalink = detail.postUrl || detail.url;
  const url = typeof permalink === 'string' ? URL.parse(permalink) : null;
  const expectedHost = platform === 'facebook' ? 'facebook.com' : 'linkedin.com';
  if (url?.protocol === 'https:' && !url.username && !url.password &&
      [expectedHost, 'www.' + expectedHost].includes(url.host)) return url.href;
  if (platform === 'facebook' && /^\d+(?:_\d+)?$/.test(detail.id)) return 'https://www.facebook.com/' + detail.id;
  if (platform === 'linkedin' && /^urn:li:(?:share|ugcPost|activity):\d+$/.test(detail.id)) {
    return 'https://www.linkedin.com/feed/update/' + detail.id + '/';
  }
  return '';
}
