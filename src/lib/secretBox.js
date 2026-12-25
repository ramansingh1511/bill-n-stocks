import crypto from 'node:crypto';

/**
 * Encrypts small secrets (shop database tokens) with AES-256-GCM under a key that lives only in the host's settings
 * (SHOP_TOKEN_KEY, 32 random bytes as base64). The database holds "v1:iv:tag:ciphertext"; without the key it is useless,
 * and GCM refuses anything changed.
 */
export function createSecretBox(keyBase64) {
  const key = Buffer.from(String(keyBase64 || ''), 'base64');
  if (key.length !== 32) throw new Error('SHOP_TOKEN_KEY must be 32 random bytes in base64 (openssl rand -base64 32).');
  return {
    seal(plain) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
      return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
    },
    open(sealed) {
      if (!sealed) return '';
      const [v, iv, tag, ct] = String(sealed).split(':');
      if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('The stored token is not in a known format.');
      const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      d.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
    },
  };
}
