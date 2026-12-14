import { describe, it, expect } from 'vitest';
import { buildUgcPayload, linkedinPostUrl } from '../src/linkedin';
import { stripMarkdownFence } from '../src/ai';
import { encryptToken, decryptToken } from '../src/crypto';

describe('buildUgcPayload', () => {
  it('builds a NONE payload for plain text', () => {
    const p = buildUgcPayload('urn:li:person:123', 'hello', null);
    expect(p.author).toBe('urn:li:person:123');
    expect(p.lifecycleState).toBe('PUBLISHED');
    const sc = p.specificContent['com.linkedin.ugc.ShareContent'] as Record<string, unknown>;
    expect(sc['shareCommentary']).toEqual({ text: 'hello' });
    expect(sc['shareMediaCategory']).toBe('NONE');
    expect(sc['media']).toBeUndefined();
  });

  it('builds an ARTICLE payload with a single link', () => {
    const p = buildUgcPayload('urn:li:person:123', 'check this', 'https://example.com');
    const sc = p.specificContent['com.linkedin.ugc.ShareContent'] as Record<string, unknown>;
    expect(sc['shareMediaCategory']).toBe('ARTICLE');
    expect(sc['media']).toEqual([{ status: 'READY', originalUrl: 'https://example.com' }]);
  });
});

describe('linkedinPostUrl', () => {
  it('builds a permalink from a share URN', () => {
    expect(linkedinPostUrl('urn:li:share:12345')).toBe(
      'https://www.linkedin.com/feed/update/urn:li:share:12345',
    );
  });
});

describe('stripMarkdownFence', () => {
  it('strips a wrapping code fence', () => {
    expect(stripMarkdownFence('```markdown\n# Hi\n```')).toBe('# Hi');
  });
  it('leaves plain text alone', () => {
    expect(stripMarkdownFence('# Hi')).toBe('# Hi');
  });
});

describe('token crypto', () => {
  it('round-trips encrypt/decrypt', async () => {
    const secret = 'test-secret-key-0123456789abcdef';
    const token = 'AQVmy-access-token';
    const cipher = await encryptToken(secret, token);
    expect(cipher).not.toContain(token);
    const plain = await decryptToken(secret, cipher);
    expect(plain).toBe(token);
  });

  it('fails to decrypt with a wrong key', async () => {
    const cipher = await encryptToken('right-key-0123456789abcdefghijklmn', 'secret');
    await expect(decryptToken('wrong-key-0123456789abcdefghijklmn', cipher)).rejects.toThrow();
  });
});
