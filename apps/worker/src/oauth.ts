/**
 * LinkedIn OAuth 3-legged flow ("Share on LinkedIn" product, scope
 * `w_member_social`), plus OIDC `id_token` decoding for the member `sub`.
 *
 * The OAuth `state` is **stateless**: `base64url(payload).base64url(HMAC-SHA256)`
 * over `{ nonce, iat, exp }`, exactly like the session token in `auth.ts`.
 * Nothing is written to D1, so the public `GET /api/auth/login` cannot be used
 * for anonymous write amplification (see `oauthStateSecret` for the key).
 */

import { base64UrlToBytes, bytesToBase64Url, timingSafeEqual } from './auth';

export const LINKEDIN_SCOPE = 'openid profile email w_member_social';

const AUTHORIZE_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';

/** OAuth state lifetime: 10 minutes to finish the LinkedIn consent screen. */
export const OAUTH_STATE_TTL_SECONDS = 600;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface OAuthStatePayload {
  /** Random per-flow value (keeps two flows distinguishable). */
  nonce: string;
  /** Issued-at, unix seconds. */
  iat: number;
  /** Expiry, unix seconds. */
  exp: number;
}

/**
 * Key that signs the stateless OAuth state: `AUTH_SECRET` when set (production),
 * otherwise `LINKEDIN_CLIENT_SECRET` so local dev without `AUTH_SECRET` still
 * completes the OAuth flow. Never empty in a usable deployment.
 */
export function oauthStateSecret(
  env: { AUTH_SECRET?: string; LINKEDIN_CLIENT_SECRET?: string },
): string {
  return env.AUTH_SECRET || env.LINKEDIN_CLIENT_SECRET || '';
}

async function hmacState(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)));
}

/** Sign a stateless OAuth `state` parameter. */
export async function createOAuthState(
  secret: string,
  ttlSeconds: number = OAUTH_STATE_TTL_SECONDS,
  nowMs: number = Date.now(),
): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const payload: OAuthStatePayload = {
    nonce: crypto.randomUUID(),
    iat,
    exp: iat + Math.max(ttlSeconds, 1),
  };
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacState(secret, encodedPayload);
  return `${encodedPayload}.${bytesToBase64Url(signature)}`;
}

/** Verify a stateless OAuth `state`; `null` for anything invalid, tampered or expired. */
export async function verifyOAuthState(
  secret: string,
  state: string,
  nowMs: number = Date.now(),
): Promise<OAuthStatePayload | null> {
  if (!secret) return null;
  const parts = state.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, encodedSignature] = parts as [string, string];
  if (!encodedPayload || !encodedSignature) return null;

  const providedSignature = base64UrlToBytes(encodedSignature);
  if (!providedSignature) return null;
  const expectedSignature = await hmacState(secret, encodedPayload);
  if (!timingSafeEqual(expectedSignature, providedSignature)) return null;

  const rawPayload = base64UrlToBytes(encodedPayload);
  if (!rawPayload) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(rawPayload));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const p = parsed as Partial<OAuthStatePayload>;
  if (typeof p.nonce !== 'string' || typeof p.iat !== 'number' || typeof p.exp !== 'number') return null;
  if (!Number.isFinite(p.iat) || !Number.isFinite(p.exp)) return null;
  if (p.exp * 1000 <= nowMs) return null;
  // Reject states issued in the future (clock-skew tolerance: 60s).
  if (p.iat * 1000 > nowMs + 60_000) return null;

  return { nonce: p.nonce, iat: p.iat, exp: p.exp };
}

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  /** LinkedIn occasionally returns one; it is NOT stored (see `routes/auth.ts`). */
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

export function buildAuthorizeUrl(
  clientId: string,
  redirectUri: string,
  state: string,
): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: LINKEDIN_SCOPE,
    state,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

export async function exchangeCode(opts: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: opts.code,
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      redirect_uri: opts.redirectUri,
    }).toString(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`LinkedIn token exchange failed (${res.status}): ${text}`);
  }
  return (await res.json()) as TokenResponse;
}

/**
 * Decode the `sub` and `name` claims from an OIDC id_token (JWT) without
 * verifying the signature — signature verification is unnecessary here because
 * the token comes directly from LinkedIn's token endpoint over HTTPS.
 */
export function decodeIdToken(idToken: string): { sub?: string; name?: string; email?: string } {
  const parts = idToken.split('.');
  if (parts.length < 2) return {};
  const payload = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
  const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4);
  try {
    const json = atob(padded);
    const decoded = JSON.parse(json) as Record<string, unknown>;
    return {
      sub: typeof decoded['sub'] === 'string' ? decoded['sub'] : undefined,
      name: typeof decoded['name'] === 'string' ? decoded['name'] : undefined,
      email: typeof decoded['email'] === 'string' ? decoded['email'] : undefined,
    };
  } catch {
    return {};
  }
}
