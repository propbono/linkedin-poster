/**
 * AES-GCM encryption for the LinkedIn access token at rest.
 *
 * Cloudflare Worker secrets cannot be written at runtime, so the access token
 * (which changes on every re-auth) is stored in D1 encrypted with a key that
 * IS a Worker secret (TOKEN_ENCRYPTION_KEY). The ciphertext format is
 * `iv:tag:ciphertext`, each base64-encoded.
 *
 * Fails closed: a missing or short (< 32 chars) key is refused rather than
 * silently deriving a key from the empty string, which anyone could recompute
 * from this public repository.
 */

/** Minimum length accepted for `TOKEN_ENCRYPTION_KEY`. */
export const MIN_TOKEN_ENCRYPTION_KEY_LENGTH = 32;

/** True when `key` is present and long enough to be used for token encryption. */
export function isTokenEncryptionKeyValid(key: string | undefined | null): key is string {
  return typeof key === 'string' && key.length >= MIN_TOKEN_ENCRYPTION_KEY_LENGTH;
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  if (!isTokenEncryptionKeyValid(secret)) {
    throw new Error(
      `TOKEN_ENCRYPTION_KEY must be set to at least ${MIN_TOKEN_ENCRYPTION_KEY_LENGTH} characters`,
    );
  }
  const raw = new TextEncoder().encode(secret);
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

const toB64 = (buf: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf)));

const fromB64 = (s: string): Uint8Array => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export async function encryptToken(secret: string, plaintext: string): Promise<string> {
  const key = await deriveKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder().encode(plaintext);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc);
  return `${toB64(iv)}:${toB64(cipher)}`;
}

export async function decryptToken(secret: string, encoded: string): Promise<string> {
  const key = await deriveKey(secret);
  const parts = encoded.split(':');
  if (parts.length !== 2) throw new Error('Malformed token ciphertext');
  const iv = fromB64(parts[0]!);
  const cipher = fromB64(parts[1]!);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
  return new TextDecoder().decode(plain);
}
