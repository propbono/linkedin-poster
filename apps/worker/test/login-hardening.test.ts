import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { createMemoryDB, makeEnv } from './helpers';
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  checkLoginThrottle,
  clearFailedLogins,
  recordFailedLogin,
  resetLoginThrottle,
} from '../src/loginThrottle';
import { app } from '../src/index';

/**
 * `passwordMatches` is counted so the tests can assert that a throttled attempt
 * is rejected *before* any password comparison happens. Everything else in
 * `auth.ts` stays real.
 */
const { compareCalls } = vi.hoisted(() => ({ compareCalls: vi.fn() }));

vi.mock('../src/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/auth')>();
  return {
    ...actual,
    passwordMatches: async (env: Parameters<typeof actual.passwordMatches>[0], password: unknown) => {
      compareCalls();
      return actual.passwordMatches(env, password);
    },
  };
});

const executionCtx = {} as ExecutionContext;
const PUBLIC_ORIGIN = 'https://linkedin-poster-worker.example.workers.dev';

function call(env: Env, path: string, init: RequestInit = {}, origin = PUBLIC_ORIGIN): Promise<Response> {
  return app.fetch(new Request(`${origin}${path}`, init), env, executionCtx);
}

function login(env: Env, password: string, ip: string, origin = PUBLIC_ORIGIN): Promise<Response> {
  return call(
    env,
    '/api/auth/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify({ password }),
    },
    origin,
  );
}

beforeEach(() => {
  resetLoginThrottle();
  compareCalls.mockClear();
});

describe('local-only dev bypass', () => {
  /** `pnpm dev` config: dev environment, no secrets at all, local APP_URL. */
  const devEnv = () =>
    makeEnv({
      ENVIRONMENT: 'dev',
      APP_PASSWORD: undefined,
      AUTH_SECRET: undefined,
      AGENT_TOKEN: undefined,
      APP_URL: 'http://localhost:5173',
    });

  it('bypasses the gate on local hostnames', async () => {
    const env = devEnv();
    for (const origin of ['http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787', 'http://foo.localhost:8787']) {
      expect((await call(env, '/api/stats', {}, origin)).status, origin).toBe(200);
      expect((await call(env, '/api/posts', {}, origin)).status, origin).toBe(200);
      expect((await call(env, '/api/agent/posts', { method: 'POST', body: '{}' }, origin)).status, origin).toBe(400);
    }
  });

  it('never bypasses on a spoofed local Host header when APP_URL is public', async () => {
    // APP_URL is the worker's own config, so a client-supplied `Host: localhost`
    // cannot open the gate even in dev with no AUTH_SECRET.
    const env = makeEnv({
      ENVIRONMENT: 'dev',
      APP_PASSWORD: undefined,
      AUTH_SECRET: undefined,
      AGENT_TOKEN: undefined,
      APP_URL: PUBLIC_ORIGIN,
    });
    expect((await call(env, '/api/stats', {}, 'http://localhost:8787')).status).toBe(503);
    expect((await login(env, 'anything', '198.51.100.20', 'http://localhost:8787')).status).toBe(503);
  });

  it('never bypasses when APP_URL is missing (no committed localhost default)', async () => {
    // APP_URL is not committed to wrangler.toml, so a deploy that never sets it
    // has no local origin and cannot bypass even with a spoofed local Host.
    const env = makeEnv({
      ENVIRONMENT: 'dev',
      APP_PASSWORD: undefined,
      AUTH_SECRET: undefined,
      AGENT_TOKEN: undefined,
      APP_URL: undefined,
    });
    expect((await call(env, '/api/stats', {}, 'http://localhost:8787')).status).toBe(503);
    expect((await login(env, 'anything', '198.51.100.21', 'http://localhost:8787')).status).toBe(503);
  });

  it('never bypasses on a public host, even with ENVIRONMENT=dev and no AUTH_SECRET', async () => {
    const env = devEnv();
    for (const origin of [PUBLIC_ORIGIN, 'https://linkedin-poster.pages.dev', 'http://10.0.0.7:8787']) {
      const res = await call(env, '/api/stats', {}, origin);
      expect(res.status, origin).toBe(503);
      expect(((await res.json()) as { error: string }).error, origin).toBe('auth_not_configured');

      // Agent routes fail closed too (401, not open).
      expect((await call(env, '/api/agent/posts', { method: 'POST', body: '{}' }, origin)).status, origin).toBe(401);
    }

    // Login must not hand out the dev sentinel token from a public host.
    const res = await login(env, 'anything', '198.51.100.1');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('auth_not_configured');

    // ...while the same env still works locally.
    const local = await login(env, 'anything', '198.51.100.1', 'http://localhost:8787');
    expect(local.status).toBe(200);
    expect(((await local.json()) as { token: string }).token).toBe('dev-bypass');
  });

  it('never bypasses when AUTH_SECRET is set, on any host', async () => {
    // AUTH_SECRET set + APP_PASSWORD missing -> still fails closed in dev.
    const halfConfigured = makeEnv({ ENVIRONMENT: 'dev', APP_PASSWORD: undefined });
    for (const origin of ['http://localhost:8787', PUBLIC_ORIGIN]) {
      expect((await call(halfConfigured, '/api/stats', {}, origin)).status, origin).toBe(503);
      expect((await login(halfConfigured, 'dev', '198.51.100.2', origin)).status, origin).toBe(503);
    }

    // Fully configured in dev: sessions are enforced on localhost as well.
    const configured = makeEnv({ ENVIRONMENT: 'dev' });
    expect((await call(configured, '/api/stats', {}, 'http://localhost:8787')).status).toBe(401);
    expect((await login(configured, 'wrong', '198.51.100.3', 'http://localhost:8787')).status).toBe(401);
  });
});

describe('durable (D1-backed) login throttle', () => {
  it('returns 429 for the 6th attempt after a fresh middleware invocation (D1, not memory)', async () => {
    const db = createMemoryDB();
    const env = makeEnv({ DB: db });
    const ip = '198.51.100.9';

    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      expect((await login(env, `wrong-${i}`, ip)).status).toBe(401);
    }
    // The durable row now holds the count.
    expect(db.loginAttempts.get(ip)?.failures).toBe(LOGIN_MAX_FAILURES);

    // Simulate a cold isolate: the in-memory layer is gone, D1 is not.
    resetLoginThrottle();
    compareCalls.mockClear();

    const limited = await login(env, env.APP_PASSWORD as string, ip);
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { error: string }).error).toBe('too_many_attempts');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    // Rejected before any password comparison.
    expect(compareCalls).not.toHaveBeenCalled();

    // Another IP is unaffected.
    expect((await login(env, env.APP_PASSWORD as string, '198.51.100.10')).status).toBe(200);
  });

  it('clears the durable counter after a successful login', async () => {
    const db = createMemoryDB();
    const env = makeEnv({ DB: db });
    const ip = '198.51.100.11';

    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i += 1) {
      expect((await login(env, 'nope', ip)).status).toBe(401);
    }
    expect(db.loginAttempts.get(ip)?.failures).toBe(LOGIN_MAX_FAILURES - 1);

    expect((await login(env, env.APP_PASSWORD as string, ip)).status).toBe(200);
    expect(db.loginAttempts.size).toBe(0);

    // A fresh isolate would have an empty memory map; D1 is cleared too, so the
    // next failure is a plain 401 rather than a 429.
    resetLoginThrottle();
    expect((await login(env, 'nope', ip)).status).toBe(401);
  });

  it('stores no password material, only ip / window_start / failures', async () => {
    const db = createMemoryDB();
    const env = makeEnv({ DB: db });
    await login(env, 'super-secret-guess', '198.51.100.12');

    const row = db.loginAttempts.get('198.51.100.12');
    expect(row).toBeDefined();
    expect(Object.keys(row as object).sort()).toEqual(['failures', 'ip', 'window_start']);
    expect(JSON.stringify([...db.loginAttempts.values()])).not.toContain('super-secret-guess');
  });

  it('allows the IP again once the 15-minute window expires', async () => {
    const db = createMemoryDB();
    const ip = '198.51.100.13';
    const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);

    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      await recordFailedLogin(db, ip, t0);
    }
    expect((await checkLoginThrottle(db, ip, t0 + 1_000)).status).toBe('limited');
    expect((await checkLoginThrottle(db, ip, t0 + LOGIN_WINDOW_MS + 1)).status).toBe('allowed');

    // The reset is durable: the next failure starts a fresh window at 1.
    await recordFailedLogin(db, ip, t0 + LOGIN_WINDOW_MS + 1);
    expect(db.loginAttempts.get(ip)).toMatchObject({ failures: 1, window_start: t0 + LOGIN_WINDOW_MS + 1 });
  });

  it('prunes expired rows so the table stays bounded', async () => {
    const db = createMemoryDB();
    const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);

    await recordFailedLogin(db, '203.0.113.1', t0);
    await recordFailedLogin(db, '203.0.113.2', t0);
    expect(db.loginAttempts.size).toBe(2);

    await recordFailedLogin(db, '203.0.113.3', t0 + LOGIN_WINDOW_MS + 1);
    expect([...db.loginAttempts.keys()]).toEqual(['203.0.113.3']);
  });

  it('fails closed (503) when D1 cannot be read, before any password comparison', async () => {
    const broken = {
      prepare() {
        throw new Error('D1_ERROR: no such table: login_attempts');
      },
    } as unknown as D1Database;

    expect((await checkLoginThrottle(broken, '198.51.100.14')).status).toBe('unavailable');
    expect((await login(makeEnv({ DB: broken }), 'correct-horse-battery-staple', '198.51.100.14')).status).toBe(503);
    expect(compareCalls).not.toHaveBeenCalled();
  });

  it('keeps the in-memory layer as the cheap first line', async () => {
    // A DB that would report "allowed" still gets rejected by memory once the
    // in-memory counter is exhausted (no D1 round trip needed).
    const env = makeEnv();
    const ip = '198.51.100.15';
    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      expect((await login(env, 'nope', ip)).status).toBe(401);
    }
    compareCalls.mockClear();
    expect((await login(env, 'nope', ip)).status).toBe(429);
    expect(compareCalls).not.toHaveBeenCalled();

    // And a successful login for a different IP still clears that IP only.
    await recordFailedLogin(env.DB, '198.51.100.16');
    await clearFailedLogins(env.DB, '198.51.100.16');
  });
});
