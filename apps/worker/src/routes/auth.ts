import { Hono } from 'hono';
import type { Env } from '../env';
import { Repo } from '../db';
import { encryptToken, isTokenEncryptionKeyValid } from '../crypto';
import {
  buildAuthorizeUrl,
  exchangeCode,
  decodeIdToken,
  createOAuthState,
  verifyOAuthState,
  oauthStateSecret,
} from '../oauth';
import { getAuthState } from '../scheduler';
import {
  createSessionToken,
  passwordMatches,
  resolveSessionTtlSeconds,
} from '../auth';
import { checkLoginThrottle, clearFailedLogins, recordFailedLogin } from '../loginThrottle';
import { isAuthConfigured, isDevBypass } from '../gate';

export const authRoutes = new Hono<{ Bindings: Env }>();

// ---------- auth ----------

/**
 * Operator login: `{ password }` -> stateless bearer session token.
 * Public by design, protected by the password check plus the per-IP throttle
 * (`loginThrottle.ts`: per-isolate memory plus the durable D1 `login_attempts`
 * table).
 */
authRoutes.post('/api/auth/login', async (c) => {
  if (!isAuthConfigured(c.env)) {
    // Local dev exception: no gate, so hand the SPA a sentinel token (any
    // non-empty password) instead of locking the UI behind a login that cannot
    // succeed. Requires the full local-only dev bypass: ENVIRONMENT=dev, no
    // AUTH_SECRET, a local APP_URL and a local request hostname (see gate.ts).
    if (isDevBypass(c.env, c.req.url)) {
      const body = await c.req.json().catch(() => null);
      const password = body && typeof body === 'object' ? (body as { password?: unknown }).password : undefined;
      if (typeof password !== 'string' || password.length === 0) {
        return c.json({ error: 'invalid_credentials', message: 'Invalid credentials' }, 401);
      }
      return c.json({
        token: 'dev-bypass',
        token_type: 'Bearer',
        expires_at: null,
        expires_in: 0,
        dev_bypass: true,
      });
    }
    return c.json(
      {
        error: 'auth_not_configured',
        message: 'This worker has no APP_PASSWORD/AUTH_SECRET set, so password login is disabled.',
      },
      503,
    );
  }

  const clientKey = c.req.header('cf-connecting-ip') ?? 'unknown';
  // The throttle check (memory, then D1) runs before any password comparison.
  const throttle = await checkLoginThrottle(c.env.DB, clientKey);
  if (throttle.status === 'limited') {
    return c.json(
      { error: 'too_many_attempts', message: 'Too many failed logins. Try again later.' },
      429,
      { 'Retry-After': String(throttle.retryAfter) },
    );
  }
  if (throttle.status === 'unavailable') {
    // Fail closed: if the durable counter cannot be read, refuse the login rather
    // than let an attacker defeat throttling by making D1 fail.
    return c.json(
      {
        error: 'throttle_unavailable',
        message: 'Brute-force protection is temporarily unavailable, so login is refused.',
      },
      503,
      { 'Retry-After': '30' },
    );
  }

  const body = await c.req.json().catch(() => null);
  const password = body && typeof body === 'object' ? (body as { password?: unknown }).password : undefined;
  if (!(await passwordMatches(c.env, password))) {
    await recordFailedLogin(c.env.DB, clientKey);
    return c.json({ error: 'invalid_credentials', message: 'Invalid credentials' }, 401);
  }

  await clearFailedLogins(c.env.DB, clientKey);
  const ttl = resolveSessionTtlSeconds(c.env);
  const { token, payload } = await createSessionToken(c.env.AUTH_SECRET as string, ttl);
  return c.json({
    token,
    token_type: 'Bearer',
    expires_at: new Date(payload.exp * 1000).toISOString(),
    expires_in: ttl,
  });
});

/** Tokens are stateless; logout just tells the SPA/CLI to drop its token. */
authRoutes.post('/api/auth/logout', (c) => c.json({ ok: true }));

authRoutes.get('/api/auth/status', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const auth = await getAuthState(repo, c.env.TOKEN_ENCRYPTION_KEY);
  if (!auth) {
    return c.json({
      connected: false,
      person_urn: null,
      name: null,
      token_expires_at: null,
      days_until_expiry: null,
      expires_soon: false,
      connected_at: null,
    });
  }
  const expiresAt = auth.tokenExpiresAt ? new Date(auth.tokenExpiresAt) : null;
  const days = expiresAt ? Math.ceil((expiresAt.getTime() - Date.now()) / 86_400_000) : null;
  return c.json({
    connected: true,
    person_urn: auth.personUrn,
    name: auth.name,
    token_expires_at: auth.tokenExpiresAt,
    days_until_expiry: days,
    expires_soon: days !== null && days <= 7,
    connected_at: auth.connectedAt,
  });
});

authRoutes.get('/api/auth/login', async (c) => {
  // The state is a stateless HMAC-signed timestamp (see `oauth.ts`), so this
  // public route performs no D1 writes at all.
  const secret = oauthStateSecret(c.env);
  if (!secret) {
    return c.json(
      {
        error: 'auth_not_configured',
        message: 'AUTH_SECRET (or LINKEDIN_CLIENT_SECRET in dev) is not set, so the LinkedIn OAuth flow cannot be started.',
      },
      503,
    );
  }
  const state = await createOAuthState(secret);
  const url = buildAuthorizeUrl(c.env.LINKEDIN_CLIENT_ID, c.env.LINKEDIN_REDIRECT_URI, state);
  return c.redirect(url);
});

authRoutes.get('/api/auth/callback', async (c) => {
  const appUrl = c.env.APP_URL || 'http://localhost:5173';
  const code = c.req.query('code');
  const state = c.req.query('state');
  const error = c.req.query('error');
  const errorDescription = c.req.query('error_description');

  if (error) {
    return c.redirect(`${appUrl}/auth/error?message=${encodeURIComponent(errorDescription || error)}`);
  }
  if (!code || !state) {
    return c.redirect(`${appUrl}/auth/error?message=${encodeURIComponent('Missing code or state')}`);
  }

  const fail = (message: string) =>
    c.redirect(`${appUrl}/auth/error?message=${encodeURIComponent(message)}`);

  const valid = await verifyOAuthState(oauthStateSecret(c.env), state);
  if (!valid) {
    return fail('Invalid or expired OAuth state');
  }

  // Fail closed: without a usable key the token would be encrypted with a key
  // derived from the empty/short string (the repo is public). Refuse to connect.
  if (!isTokenEncryptionKeyValid(c.env.TOKEN_ENCRYPTION_KEY)) {
    return fail(
      'auth_not_configured: TOKEN_ENCRYPTION_KEY must be set to at least 32 characters to connect LinkedIn.',
    );
  }

  const repo = new Repo(c.env.DB);
  await repo.init();

  try {
    const token = await exchangeCode({
      code,
      clientId: c.env.LINKEDIN_CLIENT_ID,
      clientSecret: c.env.LINKEDIN_CLIENT_SECRET,
      redirectUri: c.env.LINKEDIN_REDIRECT_URI,
    });
    const claims = token.id_token ? decodeIdToken(token.id_token) : {};
    const personUrn = claims.sub ? `urn:li:person:${claims.sub}` : null;

    // Identity pinning: once a connection exists, only that same LinkedIn member
    // may replace it. A different member is refused and the stored connection is
    // left untouched. First-time connect (no stored auth record) stays open.
    const existing = await repo.getSetting<{ person_urn?: string | null }>('auth');
    if (existing && personUrn !== (existing.person_urn ?? null)) {
      return fail(
        'This LinkedIn member does not match the connected account. Disconnect LinkedIn first to connect a different member.',
      );
    }

    const ciphertext = await encryptToken(c.env.TOKEN_ENCRYPTION_KEY, token.access_token);
    const expiresAt = new Date(Date.now() + (token.expires_in || 5_184_000) * 1000).toISOString();

    // `refresh_token` is deliberately not stored: nothing reads it and it would
    // otherwise sit in plaintext next to the encrypted access token.
    await repo.setSetting('auth', {
      access_token_ciphertext: ciphertext,
      person_urn: personUrn,
      name: claims.name ?? null,
      token_expires_at: expiresAt,
      connected_at: new Date().toISOString(),
    });
    // A fresh token unblocks posts parked in AUTH_NEEDED: put them back in the
    // queue so the next scheduler run publishes them without a manual edit.
    await repo.requeueAuthNeeded();

    return c.redirect(`${appUrl}/auth/success`);
  } catch (err) {
    return fail((err as Error).message);
  }
});

authRoutes.post('/api/auth/disconnect', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  await repo.setSetting('auth', null);
  return c.json({ ok: true });
});
