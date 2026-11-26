import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SESSION_TTL_SECONDS,
  LOGIN_MAX_FAILURES,
  bearerToken,
  createSessionToken,
  loginThrottleStatus,
  passwordMatches,
  recordLoginFailure,
  resetLoginThrottle,
  resolveSessionTtlSeconds,
  secretsMatch,
  timingSafeEqual,
  verifySessionToken,
} from '../src/auth';
import { isPublicRoute, isAgentRoute, gateTier, isAuthConfigured, isDevBypass } from '../src/gate';
import { makeEnv } from './helpers';

describe('password check', () => {
  it('accepts the configured password', async () => {
    const env = makeEnv();
    await expect(passwordMatches(env, 'correct-horse-battery-staple')).resolves.toBe(true);
  });

  it('rejects a wrong password, an empty value and a non-string', async () => {
    const env = makeEnv();
    await expect(passwordMatches(env, 'nope')).resolves.toBe(false);
    await expect(passwordMatches(env, '')).resolves.toBe(false);
    await expect(passwordMatches(env, undefined)).resolves.toBe(false);
    await expect(passwordMatches(env, 42)).resolves.toBe(false);
  });

  it('rejects everything when APP_PASSWORD is not configured', async () => {
    const env = makeEnv({ APP_PASSWORD: undefined });
    await expect(passwordMatches(env, '')).resolves.toBe(false);
    await expect(passwordMatches(env, 'anything')).resolves.toBe(false);
  });
});

describe('secretsMatch', () => {
  it('compares arbitrary-length secrets without a length shortcut', async () => {
    await expect(secretsMatch('agent-token', 'agent-token')).resolves.toBe(true);
    await expect(secretsMatch('agent-token', 'agent-token-longer')).resolves.toBe(false);
    await expect(secretsMatch('agent-token', 'agent-toke')).resolves.toBe(false);
    await expect(secretsMatch(undefined, 'agent-token')).resolves.toBe(false);
    await expect(secretsMatch('agent-token', null)).resolves.toBe(false);
  });
});

describe('timingSafeEqual', () => {
  it('compares equal and unequal fixed-length buffers', () => {
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))).toBe(false);
  });
});

describe('session tokens', () => {
  const secret = 'unit-test-secret-0123456789';

  it('signs a verifiable token with the owner subject and TTL', async () => {
    const now = Date.UTC(2026, 0, 1);
    const { token, payload } = await createSessionToken(secret, 3600, now);
    expect(token.split('.')).toHaveLength(2);
    expect(payload).toEqual({ sub: 'owner', iat: now / 1000, exp: now / 1000 + 3600 });

    const verified = await verifySessionToken(secret, token, now + 1000);
    expect(verified).toEqual(payload);
  });

  it('defaults to a 30-day TTL', () => {
    expect(DEFAULT_SESSION_TTL_SECONDS).toBe(30 * 24 * 60 * 60);
  });

  it('rejects an expired token', async () => {
    const now = Date.UTC(2026, 0, 1);
    const { token } = await createSessionToken(secret, 60, now);
    await expect(verifySessionToken(secret, token, now + 61_000)).resolves.toBeNull();
  });

  it('rejects a tampered payload', async () => {
    const { token } = await createSessionToken(secret, 3600);
    const [payloadPart, signature] = token.split('.') as [string, string];
    const decoded = JSON.parse(atob(payloadPart!.replace(/-/g, '+').replace(/_/g, '/')));
    decoded.exp += 100_000;
    const forgedPayload = btoa(JSON.stringify(decoded)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
    await expect(verifySessionToken(secret, `${forgedPayload}.${signature}`)).resolves.toBeNull();
  });

  it('rejects a token signed with a different secret', async () => {
    const { token } = await createSessionToken('other-secret', 3600);
    await expect(verifySessionToken(secret, token)).resolves.toBeNull();
  });

  it('rejects a token issued in the future beyond the skew allowance', async () => {
    const now = Date.UTC(2026, 0, 1);
    const { token } = await createSessionToken(secret, 3600, now + 10 * 60_000);
    await expect(verifySessionToken(secret, token, now)).resolves.toBeNull();
  });

  it('rejects malformed tokens', async () => {
    for (const bad of ['', 'abc', 'a.b.c', 'not-base64!.not-base64!', '..']) {
      await expect(verifySessionToken(secret, bad)).resolves.toBeNull();
    }
  });

  it('parses bearer headers', () => {
    expect(bearerToken('Bearer abc')).toBe('abc');
    expect(bearerToken('bearer   abc ')).toBe('abc');
    expect(bearerToken('Basic abc')).toBeNull();
    expect(bearerToken(undefined)).toBeNull();
  });

  it('resolves the TTL from config with sane clamps', () => {
    expect(resolveSessionTtlSeconds({})).toBe(DEFAULT_SESSION_TTL_SECONDS);
    expect(resolveSessionTtlSeconds({ SESSION_TTL_SECONDS: '3600' })).toBe(3600);
    expect(resolveSessionTtlSeconds({ SESSION_TTL_SECONDS: 'nope' })).toBe(DEFAULT_SESSION_TTL_SECONDS);
    expect(resolveSessionTtlSeconds({ SESSION_TTL_SECONDS: '1' })).toBe(300);
  });
});

describe('login throttle', () => {
  it('locks out after the configured number of failures and recovers after the window', () => {
    resetLoginThrottle();
    const key = '203.0.113.7';
    const now = Date.UTC(2026, 0, 1);
    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      expect(loginThrottleStatus(key, now).limited).toBe(false);
      recordLoginFailure(key, now);
    }
    const limited = loginThrottleStatus(key, now + 1000);
    expect(limited.limited).toBe(true);
    expect(limited.retryAfter).toBeGreaterThan(0);

    // Window rolls over.
    expect(loginThrottleStatus(key, now + 16 * 60_000).limited).toBe(false);
  });
});

describe('route classification', () => {
  it('keeps only the documented routes public', () => {
    expect(isPublicRoute('GET', '/health')).toBe(true);
    expect(isPublicRoute('GET', '/')).toBe(true);
    expect(isPublicRoute('POST', '/api/auth/login')).toBe(true);
    expect(isPublicRoute('GET', '/api/auth/login')).toBe(true);
    expect(isPublicRoute('GET', '/api/auth/callback')).toBe(true);
    expect(isPublicRoute('OPTIONS', '/api/posts')).toBe(true);

    expect(isPublicRoute('GET', '/api/auth/status')).toBe(false);
    expect(isPublicRoute('GET', '/api')).toBe(false);
    expect(isPublicRoute('GET', '/api/posts')).toBe(false);
    expect(isPublicRoute('POST', '/api/posts')).toBe(false);
    expect(isPublicRoute('PUT', '/api/settings')).toBe(false);
    expect(isPublicRoute('POST', '/api/ai')).toBe(false);
    expect(isPublicRoute('GET', '/api/stats')).toBe(false);
    expect(isPublicRoute('POST', '/api/auth/disconnect')).toBe(false);
    expect(isPublicRoute('GET', '/api/posts/')).toBe(false);
    expect(isPublicRoute('DELETE', '/api/posts/abc')).toBe(false);
  });

  it('classifies agent routes separately from session routes', () => {
    expect(isAgentRoute('/api/agent/posts')).toBe(true);
    expect(isAgentRoute('/api/agent/posts/upload')).toBe(true);
    expect(isAgentRoute('/api/agents')).toBe(false);
    expect(gateTier('POST', '/api/agent/posts')).toBe('agent');
    expect(gateTier('POST', '/api/posts')).toBe('session');
    expect(gateTier('GET', '/health')).toBe('public');
  });

  it('treats the gate as configured only with both secrets, and dev-only without AUTH_SECRET', () => {
    expect(isAuthConfigured(makeEnv())).toBe(true);
    expect(isAuthConfigured(makeEnv({ AUTH_SECRET: undefined }))).toBe(false);
    expect(isAuthConfigured(makeEnv({ APP_PASSWORD: undefined }))).toBe(false);
    expect(isDevBypass(makeEnv({ AUTH_SECRET: undefined, ENVIRONMENT: 'dev' }))).toBe(true);
    expect(isDevBypass(makeEnv({ AUTH_SECRET: undefined, ENVIRONMENT: 'production' }))).toBe(false);
    expect(isDevBypass(makeEnv({ AUTH_SECRET: undefined, ENVIRONMENT: undefined }))).toBe(false);
  });
});
