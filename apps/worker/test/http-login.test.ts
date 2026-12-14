import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import type { Env } from '../src/env';
import { createSessionToken, verifySessionToken } from '../src/auth';
import { resetLoginThrottle } from '../src/loginThrottle';
import { makeEnv } from './helpers';
import {
  call,
  json,
  sessionToken,
} from './support/httpAuth';

describe('POST /api/auth/login', () => {
  it('returns a verifiable token for the configured password', async () => {
    const env = makeEnv();
    const res = await call(env, '/api/auth/login', json({ password: env.APP_PASSWORD }));
    expect(res.status).toBe(200);

    const body = (await res.json()) as { token: string; token_type: string; expires_in: number; expires_at: string };
    expect(body.token_type).toBe('Bearer');
    expect(body.expires_in).toBe(30 * 24 * 60 * 60);
    expect(new Date(body.expires_at).getTime()).toBeGreaterThan(Date.now());

    const payload = await verifySessionToken(env.AUTH_SECRET as string, body.token);
    expect(payload).toMatchObject({ sub: 'owner' });
    expect(payload!.exp - payload!.iat).toBe(body.expires_in);

    const gated = await call(env, '/api/stats', { headers: { Authorization: `Bearer ${body.token}` } });
    expect(gated.status).toBe(200);
  });

  it('honours SESSION_TTL_SECONDS', async () => {
    const env = makeEnv({ SESSION_TTL_SECONDS: '3600' });
    const res = await call(env, '/api/auth/login', json({ password: env.APP_PASSWORD }));
    const body = (await res.json()) as { expires_in: number };
    expect(body.expires_in).toBe(3600);
  });

  it('returns a generic 401 for a wrong password', async () => {
    const env = makeEnv();
    const res = await call(env, '/api/auth/login', json({ password: 'wrong' }));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe('invalid_credentials');
    expect(body.message).toBe('Invalid credentials');
    expect(body.message).not.toContain('password');
  });

  it('returns 401 for a missing password', async () => {
    const env = makeEnv();
    const res = await call(env, '/api/auth/login', json({}));
    expect(res.status).toBe(401);
  });

  it('throttles after 5 failures and sends Retry-After', async () => {
    const env = makeEnv();
    const headers = { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.9' };
    for (let i = 0; i < 5; i += 1) {
      const res = await call(env, '/api/auth/login', {
        method: 'POST',
        headers,
        body: JSON.stringify({ password: `wrong-${i}` }),
      });
      expect(res.status).toBe(401);
    }

    const limited = await call(env, '/api/auth/login', {
      method: 'POST',
      headers,
      body: JSON.stringify({ password: env.APP_PASSWORD }),
    });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);

    // A different client IP is unaffected.
    const other = await call(env, '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.10' },
      body: JSON.stringify({ password: env.APP_PASSWORD }),
    });
    expect(other.status).toBe(200);
  });

  it('resets the failure counter after a successful login', async () => {
    const env = makeEnv();
    const headers = { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.11' };
    for (let i = 0; i < 4; i += 1) {
      await call(env, '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'nope' }) });
    }
    const ok = await call(env, '/api/auth/login', {
      method: 'POST',
      headers,
      body: JSON.stringify({ password: env.APP_PASSWORD }),
    });
    expect(ok.status).toBe(200);

    for (let i = 0; i < 4; i += 1) {
      const res = await call(env, '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'nope' }) });
      expect(res.status).toBe(401);
    }
  });
});

describe('fail closed', () => {
  it('returns 503 (not 200) when the gate is unconfigured outside dev', async () => {
    const env = makeEnv({ APP_PASSWORD: undefined, AUTH_SECRET: undefined, ENVIRONMENT: 'production' });
    const res = await call(env, '/api/posts');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('auth_not_configured');
  });

  it('refuses password login when the gate is unconfigured outside dev', async () => {
    const env = makeEnv({ APP_PASSWORD: undefined, AUTH_SECRET: undefined });
    const res = await call(env, '/api/auth/login', json({ password: '' }));
    expect(res.status).toBe(503);
  });

  it('keeps local dev working without secrets (local host only)', async () => {
    const env = makeEnv({
      APP_PASSWORD: undefined,
      AUTH_SECRET: undefined,
      AGENT_TOKEN: undefined,
      ENVIRONMENT: 'dev',
      APP_URL: 'http://localhost:5173',
    });
    const local = 'http://localhost:8787';
    expect((await call(env, '/api/stats', {}, local)).status).toBe(200);
    expect((await call(env, '/api/posts', {}, local)).status).toBe(200);
    expect((await call(env, '/api/agent/posts', json({ posts: [] }), local)).status).toBe(400);

    // The SPA still needs *a* token to render in dev; any non-empty password works.
    const login = await call(env, '/api/auth/login', json({ password: 'dev' }), local);
    expect(login.status).toBe(200);
    expect(((await login.json()) as { token: string; dev_bypass: boolean }).token).toBe('dev-bypass');
    const empty = await call(env, '/api/auth/login', json({ password: '' }), local);
    expect(empty.status).toBe(401);
  });

  it('fails closed in dev when AUTH_SECRET is set but APP_PASSWORD is missing', async () => {
    const env = makeEnv({ APP_PASSWORD: undefined, ENVIRONMENT: 'dev' });
    expect((await call(env, '/api/stats')).status).toBe(503);
    expect((await call(env, '/api/posts')).status).toBe(503);
    const login = await call(env, '/api/auth/login', json({ password: 'dev' }));
    expect(login.status).toBe(503);
    expect(((await login.json()) as { error: string }).error).toBe('auth_not_configured');
  });

  it('still enforces sessions in dev when the gate is configured', async () => {
    const env = makeEnv({ ENVIRONMENT: 'dev' });
    expect((await call(env, '/api/stats')).status).toBe(401);
    const token = await sessionToken(env);
    expect((await call(env, '/api/stats', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  });
});
