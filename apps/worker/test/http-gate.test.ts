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
  PROTECTED_ROUTES,
} from './support/httpAuth';

describe('public routes', () => {
  it('serves health and the API index without credentials', async () => {
    const env = makeEnv();
    const health = await call(env, '/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true });

    const index = await call(env, '/');
    expect(index.status).toBe(200);
  });

  it('starts the LinkedIn OAuth flow without a session', async () => {
    const env = makeEnv();
    const res = await call(env, '/api/auth/login');
    expect(res.status).toBe(302);
    const location = res.headers.get('Location') ?? '';
    expect(location).toContain('https://www.linkedin.com/oauth/v2/authorization');
    expect(location).toContain('state=');
  });

  it('answers the OAuth callback without a session (state still validated)', async () => {
    const env = makeEnv();
    const missing = await call(env, '/api/auth/callback?code=abc');
    expect(missing.status).toBe(302);
    expect(missing.headers.get('Location')).toContain('/auth/error?message=Missing%20code%20or%20state');

    // Unknown state -> rejected, exactly as before the gate existed.
    const badState = await call(env, '/api/auth/callback?code=abc&state=nope');
    expect(badState.status).toBe(302);
    expect(badState.headers.get('Location')).toContain('Invalid%20or%20expired%20OAuth%20state');
  });
});

describe('session gate', () => {
  it('rejects every previously-open route with 401 and no token', async () => {
    const env = makeEnv();
    for (const [method, path] of PROTECTED_ROUTES) {
      const res = await call(env, path, method === 'GET' ? {} : { method, body: '{}' });
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('rejects a garbage bearer token', async () => {
    const env = makeEnv();
    const res = await call(env, '/api/stats', { headers: { Authorization: 'Bearer nonsense' } });
    expect(res.status).toBe(401);
  });

  it('accepts a valid session token on every previously-open route', async () => {
    const env = makeEnv();
    const token = await sessionToken(env);
    const auth = { Authorization: `Bearer ${token}` };

    const expectations: ReadonlyArray<readonly [string, string, RequestInit, number]> = [
      ['GET', '/api/stats', { headers: auth }, 200],
      ['GET', '/api/settings', { headers: auth }, 200],
      ['PUT', '/api/settings', { ...json({ timezone: 'Europe/Warsaw' }), headers: auth }, 200],
      ['GET', '/api/posts', { headers: auth }, 200],
      ['GET', '/api/posts/missing', { headers: auth }, 404],
      ['POST', '/api/posts/parse', { ...json({ content: '# Hello\n\n- one' }), headers: auth }, 200],
      ['POST', '/api/posts', { ...json({}), headers: auth }, 400],
      ['POST', '/api/posts/upload', { ...json({}), headers: auth }, 400],
      ['PATCH', '/api/posts/missing', { method: 'PATCH', headers: auth, body: JSON.stringify({ markdown: '# Hi' }) }, 404],
      ['DELETE', '/api/posts/missing', { method: 'DELETE', headers: auth }, 404],
      ['POST', '/api/ai', { ...json({ action: 'bogus' }), headers: auth }, 400],
      ['POST', '/api/auth/disconnect', { method: 'POST', headers: auth }, 200],
      ['GET', '/api/auth/status', { headers: auth }, 200],
    ];

    for (const [method, path, init, expected] of expectations) {
      const res = await call(env, path, { ...init, method });
      expect(res.status, `${method} ${path}`).toBe(expected);
    }
  });

  it('rejects an expired session token', async () => {
    const env = makeEnv();
    const { token } = await createSessionToken(env.AUTH_SECRET as string, 60, Date.now() - 3_600_000);
    const res = await call(env, '/api/posts', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
  });

  it('rejects a tampered session token', async () => {
    const env = makeEnv();
    const token = await sessionToken(env);
    const [payload, signature] = token.split('.') as [string, string];
    const tampered = `${payload!.slice(0, -1)}${payload!.endsWith('A') ? 'B' : 'A'}.${signature}`;
    const res = await call(env, '/api/posts', { headers: { Authorization: `Bearer ${tampered}` } });
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with another secret', async () => {
    const env = makeEnv();
    const { token } = await createSessionToken('some-other-secret', 3600);
    const res = await call(env, '/api/posts', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
  });
});

describe('agent credentials', () => {
  it('accepts AGENT_TOKEN on the agent route', async () => {
    const env = makeEnv();
    const headers = { Authorization: `Bearer ${env.AGENT_TOKEN}` };
    const ok = await call(env, '/api/agent/posts', {
      ...json({ posts: [{ markdown: '# Hi', scheduled_at: '2026-12-01T10:00:00Z' }] }),
      headers,
    });
    expect(ok.status).toBe(200);

    const upload = await call(env, '/api/agent/posts/upload', {
      ...json({ content: '---\nscheduled_at: 2026-12-01T09:00:00Z\n---\n# Hi' }),
      headers,
    });
    expect(upload.status).toBe(200);
  });

  it('rejects AGENT_TOKEN everywhere outside /api/agent/*', async () => {
    const env = makeEnv();
    const headers = { Authorization: `Bearer ${env.AGENT_TOKEN}` };
    for (const path of ['/api/posts', '/api/stats', '/api/settings', '/api/auth/status']) {
      const res = await call(env, path, { headers });
      expect(res.status, path).toBe(401);
    }
  });

  it('rejects the agent route without a token', async () => {
    const env = makeEnv();
    const res = await call(env, '/api/agent/posts', json({ posts: [] }));
    expect(res.status).toBe(401);
  });

  it('rejects the agent route when AGENT_TOKEN is not configured', async () => {
    const env = makeEnv({ AGENT_TOKEN: undefined });
    const res = await call(env, '/api/agent/posts', json({ posts: [] }));
    expect(res.status).toBe(401);
  });

  it('does not accept a session token on the agent route (agent credential only)', async () => {
    const env = makeEnv();
    const token = await sessionToken(env);
    const res = await call(env, '/api/agent/posts', {
      ...json({ posts: [] }),
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
  });
});
