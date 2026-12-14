import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import type { Env } from '../src/env';
import { createSessionToken, verifySessionToken } from '../src/auth';
import { resetLoginThrottle } from '../src/loginThrottle';
import { makeEnv } from './helpers';
import {
  call,
} from './support/httpAuth';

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
