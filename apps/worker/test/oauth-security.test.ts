import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/index';
import type { Env } from '../src/env';
import { createOAuthState, verifyOAuthState } from '../src/oauth';
import { createSessionToken } from '../src/auth';
import { encryptToken, decryptToken } from '../src/crypto';
import { createFakeDB, createPostDB, makeEnv } from './helpers';

/**
 * Security regressions for the OAuth / connect flow and the debug scheduler:
 *   - F1 stateless HMAC-signed OAuth state (no anonymous D1 writes)
 *   - F2 identity pinning on the OAuth callback
 *   - F4 fail closed on a missing/short TOKEN_ENCRYPTION_KEY
 *   - F5 no plaintext refresh_token at rest
 *   - F7 debug scheduler route requires an explicit opt-in
 */

const executionCtx = {} as ExecutionContext;
const ALICE = 'urn:li:person:alice';
const BOB = 'urn:li:person:bob';

function call(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  return app.fetch(new Request(`https://worker.test${path}`, init), env, executionCtx);
}

function idToken(claims: Record<string, unknown>): string {
  const b64 = (value: unknown) => btoa(JSON.stringify(value));
  return `${b64({ alg: 'none' })}.${b64(claims)}.sig`;
}

function tokenFetch(token: Record<string, unknown>) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    return new Response(JSON.stringify(token), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

async function validState(env: Env): Promise<string> {
  return createOAuthState(env.AUTH_SECRET as string);
}

async function errorMessage(res: Response): Promise<string> {
  const location = res.headers.get('Location') ?? '';
  expect(res.status).toBe(302);
  expect(location).toContain('/auth/error?message=');
  return decodeURIComponent(location.split('/auth/error?message=')[1] ?? '');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------- F1: stateless OAuth state ----------

describe('OAuth state (stateless HMAC, no D1 writes)', () => {
  it('GET /api/auth/login touches no D1 table at all', async () => {
    const prepared: string[] = [];
    const db = {
      prepare(sql: string) {
        prepared.push(sql);
        const stmt = {
          bind: () => stmt,
          run: async () => ({ success: true, meta: {}, results: [] }),
          all: async () => ({ success: true, meta: {}, results: [] }),
          first: async () => null,
        };
        return stmt;
      },
    } as unknown as D1Database;
    const env = makeEnv({ DB: db });

    const res = await call(env, '/api/auth/login');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toContain('state=');
    expect(prepared).toEqual([]);
  });

  it('round-trips a signed state, and rejects tampered/expired/wrong-secret states', async () => {
    const secret = 'state-secret-0123456789abcdef';
    const now = Date.now();
    const state = await createOAuthState(secret, 600, now);

    expect(await verifyOAuthState(secret, state, now)).toMatchObject({ nonce: expect.any(String) });

    const [payload, sig] = state.split('.') as [string, string];
    const tampered = `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}.${sig}`;
    expect(await verifyOAuthState(secret, tampered, now)).toBeNull();
    expect(await verifyOAuthState('other-secret', state, now)).toBeNull();
    expect(await verifyOAuthState(secret, state, now + 601_000)).toBeNull();
    expect(await verifyOAuthState(secret, 'nope', now)).toBeNull();
  });

  it('the callback rejects a tampered state without exchanging the code', async () => {
    const env = makeEnv({ DB: createPostDB() });
    const calls = tokenFetch({ access_token: 'tok', expires_in: 3600 });
    const res = await call(env, '/api/auth/callback?code=abc&state=tampered.state');
    expect(await errorMessage(res)).toContain('Invalid or expired OAuth state');
    expect(calls).toEqual([]);
  });

  it('completes a first-time connect with a valid signed state', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    const calls = tokenFetch({
      access_token: 'access-token',
      expires_in: 3600,
      id_token: idToken({ sub: 'alice', name: 'Alice' }),
    });

    const state = await validState(env);
    const res = await call(env, `/api/auth/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toContain('/auth/success');
    expect(calls).toEqual(['https://www.linkedin.com/oauth/v2/accessToken']);

    const stored = JSON.parse(db.settings.get('auth')!) as Record<string, unknown>;
    expect(stored['person_urn']).toBe(ALICE);
  });

  it('keeps the local dev OAuth start working when AUTH_SECRET is unset', async () => {
    const env = makeEnv({
      AUTH_SECRET: undefined,
      ENVIRONMENT: 'dev',
      APP_URL: 'http://localhost:5173',
    });
    const res = await call(env, '/api/auth/login');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toContain('https://www.linkedin.com/oauth/v2/authorization');
  });
});

// ---------- F2: identity pinning ----------

describe('OAuth callback identity pinning', () => {
  it('refuses a different LinkedIn member and keeps the existing connection untouched', async () => {
    const originalCiphertext = await encryptToken(
      makeEnv().TOKEN_ENCRYPTION_KEY,
      'existing-access-token',
    );
    const existingAuth = {
      access_token_ciphertext: originalCiphertext,
      person_urn: ALICE,
      name: 'Alice',
      token_expires_at: '2027-01-01T00:00:00Z',
      connected_at: '2026-01-01T00:00:00Z',
    };
    const db = createPostDB([], { auth: JSON.stringify(existingAuth) });
    const env = makeEnv({ DB: db, LINKEDIN_CLIENT_SECRET: 'test-client-secret' });
    tokenFetch({
      access_token: 'attacker-token',
      expires_in: 3600,
      id_token: idToken({ sub: 'bob', name: 'Bob' }),
    });

    const state = await validState(env);
    const res = await call(env, `/api/auth/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(await errorMessage(res)).toContain('does not match the connected account');
    expect(JSON.parse(db.settings.get('auth')!)).toEqual(existingAuth);
  });

  it('accepts a re-connect by the same LinkedIn member', async () => {
    const originalCiphertext = await encryptToken(
      makeEnv().TOKEN_ENCRYPTION_KEY,
      'existing-access-token',
    );
    const db = createPostDB([], {
      auth: JSON.stringify({
        access_token_ciphertext: originalCiphertext,
        person_urn: ALICE,
        name: 'Alice',
        token_expires_at: '2027-01-01T00:00:00Z',
        connected_at: '2026-01-01T00:00:00Z',
      }),
    });
    const env = makeEnv({ DB: db });
    tokenFetch({
      access_token: 'new-access-token',
      expires_in: 3600,
      id_token: idToken({ sub: 'alice', name: 'Alice' }),
    });

    const state = await validState(env);
    const res = await call(env, `/api/auth/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(res.headers.get('Location')).toContain('/auth/success');

    const stored = JSON.parse(db.settings.get('auth')!) as Record<string, unknown>;
    expect(stored['person_urn']).toBe(ALICE);
    expect(
      await decryptToken(env.TOKEN_ENCRYPTION_KEY, stored['access_token_ciphertext'] as string),
    ).toBe('new-access-token');
  });

  it('leaves first-time connect open (no stored record yet)', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    tokenFetch({
      access_token: 'first-token',
      expires_in: 3600,
      id_token: idToken({ sub: 'bob', name: 'Bob' }),
    });
    const state = await validState(env);
    const res = await call(env, `/api/auth/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(res.headers.get('Location')).toContain('/auth/success');
    expect(JSON.parse(db.settings.get('auth')!)['person_urn']).toBe(BOB);
  });
});

// ---------- F4: encryption key fail closed ----------

describe('TOKEN_ENCRYPTION_KEY fail closed', () => {
  it('refuses to connect when the key is missing, without exchanging the code', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db, TOKEN_ENCRYPTION_KEY: '' });
    const calls = tokenFetch({ access_token: 'tok', expires_in: 3600 });
    const state = await validState(env);

    const res = await call(env, `/api/auth/callback?code=abc&state=${encodeURIComponent(state)}`);
    const message = await errorMessage(res);
    expect(message).toContain('auth_not_configured');
    expect(message).toContain('TOKEN_ENCRYPTION_KEY');
    expect(calls).toEqual([]);
    expect(db.settings.get('auth')).toBeUndefined();
  });

  it('refuses to connect when the key is shorter than 32 characters', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db, TOKEN_ENCRYPTION_KEY: 'too-short-key-0123456789' });
    const calls = tokenFetch({ access_token: 'tok', expires_in: 3600 });
    const state = await validState(env);

    const res = await call(env, `/api/auth/callback?code=abc&state=${encodeURIComponent(state)}`);
    const message = await errorMessage(res);
    expect(message).toContain('TOKEN_ENCRYPTION_KEY');
    expect(calls).toEqual([]);
    expect(db.settings.get('auth')).toBeUndefined();
  });

  it('crypto primitives themselves refuse an empty/short key', async () => {
    await expect(encryptToken('', 'secret')).rejects.toThrow(/TOKEN_ENCRYPTION_KEY/);
    await expect(encryptToken('short', 'secret')).rejects.toThrow(/TOKEN_ENCRYPTION_KEY/);
    await expect(decryptToken('', 'a:b')).rejects.toThrow(/TOKEN_ENCRYPTION_KEY/);
  });
});

// ---------- F5: no plaintext refresh_token ----------

describe('refresh_token is never stored in plaintext', () => {
  it('drops a refresh_token returned by LinkedIn (nothing reads it)', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    tokenFetch({
      access_token: 'access-token',
      expires_in: 3600,
      refresh_token: 'plaintext-refresh-token-value',
      id_token: idToken({ sub: 'alice', name: 'Alice' }),
    });

    const state = await validState(env);
    const res = await call(env, `/api/auth/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(res.headers.get('Location')).toContain('/auth/success');

    const raw = db.settings.get('auth')!;
    expect(raw).not.toContain('plaintext-refresh-token-value');
    expect(JSON.parse(raw)).not.toHaveProperty('refresh_token');
  });
});

// ---------- F7: debug scheduler explicit opt-in ----------

describe('POST /api/debug/run-scheduler opt-in', () => {
  it('is 404 in ENVIRONMENT=dev without the explicit opt-in', async () => {
    const env = makeEnv({ ENVIRONMENT: 'dev', DB: createFakeDB() });
    const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
    const res = await call(env, '/api/debug/run-scheduler', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
  });

  it('runs when ENABLE_DEBUG_SCHEDULER=true is explicitly set', async () => {
    const env = makeEnv({
      ENVIRONMENT: 'dev',
      ENABLE_DEBUG_SCHEDULER: 'true',
      DB: createFakeDB(),
    });
    const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
    const res = await call(env, '/api/debug/run-scheduler', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ posted: 0, failed: 0 });
  });
});
