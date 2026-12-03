import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';

const directory = new URL('../data/', import.meta.url);
const keyFile = new URL('relay-encryption.key', directory);

async function encryptionKey(value) {
  if (value) {
    const key = Buffer.from(value, 'base64url');
    if (key.length !== 32) throw new Error('RELAY_ENCRYPTION_KEY must encode 32 bytes.');
    return key;
  }
  try { return await readFile(keyFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = new URL('relay-key-' + randomBytes(16).toString('hex'), directory);
  await writeFile(temporary, randomBytes(32), { flag: 'wx', mode: 0o600 });
  try { await link(temporary, keyFile); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { await unlink(temporary); }
  return readFile(keyFile);
}

export function relayCredentials(store, env) {
  let keyPromise;
  const key = () => keyPromise ??= encryptionKey(env.RELAY_ENCRYPTION_KEY)
    .catch(error => { keyPromise = undefined; throw error; });
  return {
    async read(workspace) {
      const [row] = await store.query('SELECT encrypted_key FROM relay_credentials WHERE workspace_id=?', [workspace]);
      if (!row) return null;
      try {
        const encrypted = row.encrypted_key;
        const decipher = createDecipheriv('aes-256-gcm', await key(), encrypted.subarray(0, 12));
        decipher.setAAD(Buffer.from(workspace));
        decipher.setAuthTag(encrypted.subarray(12, 28));
        return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString();
      } catch { return ''; }
    },
    async save(workspace, value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', await key(), iv);
      cipher.setAAD(Buffer.from(workspace));
      const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
      const encrypted = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
      await store.query(
        'INSERT INTO relay_credentials (workspace_id,encrypted_key) VALUES (?,?) ON DUPLICATE KEY UPDATE encrypted_key=?',
        [workspace, encrypted, encrypted]
      );
    },
  };
}
