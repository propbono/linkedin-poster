import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import type { Env } from '../src/env';
import { createSessionToken, verifySessionToken } from '../src/auth';
import { resetLoginThrottle } from '../src/loginThrottle';
import { makeEnv } from './helpers';

const executionCtx = {} as ExecutionContext;

function call(env: Env, path: string, init: RequestInit = {}, origin = 'https://worker.test'): Promise<Response> {
  return app.fetch(new Request(`${origin}${path}`, init), env, executionCtx);
}

function json(payload: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

async function sessionToken(env: Env): Promise<string> {
  const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
  return token;
}

/** Routes that were completely open before the gate existed. */
const PROTECTED_ROUTES: ReadonlyArray<readonly [string, string]> = [
  ['GET', '/api/auth/status'],
  ['POST', '/api/auth/disconnect'],
  ['GET', '/api/posts'],
  ['GET', '/api/posts/some-id'],
  ['POST', '/api/posts'],
  ['POST', '/api/posts/parse'],
  ['POST', '/api/posts/upload'],
  ['PATCH', '/api/posts/some-id'],
  ['DELETE', '/api/posts/some-id'],
  ['GET', '/api/stats'],
  ['GET', '/api/settings'],
  ['PUT', '/api/settings'],
  ['POST', '/api/ai'],
];

beforeEach(() => {
  resetLoginThrottle();
});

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

describe('CORS allowlist', () => {
  it('reflects the localhost dev origin on preflight', async () => {
    const env = makeEnv();
    const res = await call(env, '/api/posts', {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    expect(res.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain('authorization');
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('PATCH');
  });

  it('reflects the configured APP_URL origin on preflight', async () => {
    const env = makeEnv({ APP_URL: 'https://linkedin-poster.pages.dev' });
    const res = await call(env, '/api/stats', {
      method: 'OPTIONS',
      headers: { Origin: 'https://linkedin-poster.pages.dev', 'Access-Control-Request-Method': 'GET' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://linkedin-poster.pages.dev');
  });

  it('never reflects an arbitrary origin', async () => {
    const env = makeEnv();
    const preflight = await call(env, '/api/posts', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const health = await call(env, '/health', { headers: { Origin: 'https://evil.example' } });
    expect(health.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const allowed = await call(env, '/health', { headers: { Origin: 'http://localhost:5173' } });
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
  });
});
