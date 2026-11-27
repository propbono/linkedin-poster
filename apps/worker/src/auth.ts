/**
 * Single-operator auth primitives: password check, stateless session tokens and
 * the in-memory login throttle.
 *
 * Two credentials gate this app (see `gate.ts`):
 *   - `APP_PASSWORD` -> exchanged at `POST /api/auth/login` for a session token.
 *   - `AGENT_TOKEN`  -> bearer token for `/api/agent/*` (CLI / external agents).
 *
 * Session tokens are stateless: `base64url(payload).base64url(hmacSHA256)`,
 * signed with `AUTH_SECRET`. No session table, no multi-user accounts.
 */

import type { Env } from './env';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const SESSION_SUBJECT = 'owner';
/** Default session lifetime: 30 days. Override with `SESSION_TTL_SECONDS`. */
export const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface SessionPayload {
  /** Always `"owner"` — this app has exactly one operator. */
  sub: string;
  /** Issued-at, unix seconds. */
  iat: number;
  /** Expiry, unix seconds. */
  exp: number;
}

// ---------- encoding ----------

/** base64url (no padding) from raw bytes. */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

/** base64url -> raw bytes; `null` when the input is not valid base64. */
export function base64UrlToBytes(value: string): Uint8Array | null {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = normalized.length % 4 === 0 ? 0 : 4 - (normalized.length % 4);
    const binary = atob(normalized + '='.repeat(padLength));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

// ---------- constant-time comparison ----------

/**
 * Constant-time byte comparison (the Workers/WebCrypto equivalent of Node's
 * `crypto.timingSafeEqual`). Callers only ever pass fixed-length values —
 * SHA-256 digests or HMAC tags — so the length check never leaks a secret
 * length; it only rejects malformed input early.
 */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function hmacSha256(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)));
}

/**
 * Constant-time credential comparison via equal-length SHA-256 digests, so the
 * comparison cost does not depend on the candidate's length.
 */
export async function secretsMatch(expected: string | undefined, provided: string | null): Promise<boolean> {
  if (!expected || provided === null) return false;
  const [expectedDigest, providedDigest] = await Promise.all([sha256(expected), sha256(provided)]);
  return timingSafeEqual(expectedDigest, providedDigest);
}

/** True when `password` matches the configured `APP_PASSWORD`. */
export function passwordMatches(env: Pick<Env, 'APP_PASSWORD'>, password: unknown): Promise<boolean> {
  return secretsMatch(env.APP_PASSWORD, typeof password === 'string' ? password : null);
}

// ---------- session tokens ----------

function isSessionPayload(value: unknown): value is SessionPayload {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<SessionPayload>;
  return (
    p.sub === SESSION_SUBJECT &&
    typeof p.iat === 'number' &&
    typeof p.exp === 'number' &&
    Number.isFinite(p.iat) &&
    Number.isFinite(p.exp)
  );
}

/** Session lifetime from `SESSION_TTL_SECONDS`, clamped to [5 min, 1 year]. */
export function resolveSessionTtlSeconds(env: Pick<Env, 'SESSION_TTL_SECONDS'>): number {
  const raw = Number(env.SESSION_TTL_SECONDS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_SESSION_TTL_SECONDS;
  return Math.min(Math.max(Math.floor(raw), 300), 365 * 24 * 60 * 60);
}

/** Sign a stateless session token for the single operator. */
export async function createSessionToken(
  secret: string,
  ttlSeconds: number = DEFAULT_SESSION_TTL_SECONDS,
  nowMs: number = Date.now(),
): Promise<{ token: string; payload: SessionPayload }> {
  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = { sub: SESSION_SUBJECT, iat, exp: iat + Math.max(ttlSeconds, 1) };
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacSha256(secret, encodedPayload);
  return { token: `${encodedPayload}.${bytesToBase64Url(signature)}`, payload };
}

/**
 * Verify a session token: HMAC compared in constant time, then payload shape,
 * subject and expiry. Returns `null` for anything invalid, tampered or expired.
 */
export async function verifySessionToken(
  secret: string,
  token: string,
  nowMs: number = Date.now(),
): Promise<SessionPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, encodedSignature] = parts as [string, string];
  if (!encodedPayload || !encodedSignature) return null;

  const providedSignature = base64UrlToBytes(encodedSignature);
  if (!providedSignature) return null;
  const expectedSignature = await hmacSha256(secret, encodedPayload);
  if (!timingSafeEqual(expectedSignature, providedSignature)) return null;

  const rawPayload = base64UrlToBytes(encodedPayload);
  if (!rawPayload) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(rawPayload));
  } catch {
    return null;
  }
  if (!isSessionPayload(parsed)) return null;
  if (parsed.exp * 1000 <= nowMs) return null;
  // Reject tokens issued in the future (clock-skew tolerance: 60s).
  if (parsed.iat * 1000 > nowMs + 60_000) return null;

  return parsed;
}

/** Extract the credential from an `Authorization: Bearer <token>` header. */
export function bearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1]?.trim() || null;
}

// ---------- login throttle (per isolate, in memory) ----------

/**
 * Per-isolate brute-force limiter for `POST /api/auth/login`, keyed by
 * `cf-connecting-ip`. Cloudflare may run several isolates, so this is a
 * best-effort first layer — a WAF rate-limit rule on `/api/auth/login` is the
 * durable second layer (see README "Deploying to production").
 */
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

interface ThrottleEntry {
  failures: number;
  resetAt: number;
}

const loginFailures = new Map<string, ThrottleEntry>();

/** Remaining lockout for a client key. `retryAfter` is in seconds (0 = allowed). */
export function loginThrottleStatus(
  key: string,
  nowMs: number = Date.now(),
): { limited: boolean; retryAfter: number; failures: number } {
  const entry = loginFailures.get(key);
  if (!entry) return { limited: false, retryAfter: 0, failures: 0 };
  if (entry.resetAt <= nowMs) {
    loginFailures.delete(key);
    return { limited: false, retryAfter: 0, failures: 0 };
  }
  const limited = entry.failures >= LOGIN_MAX_FAILURES;
  return {
    limited,
    retryAfter: limited ? Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000)) : 0,
    failures: entry.failures,
  };
}

/** Record one failed login attempt for a client key. */
export function recordLoginFailure(key: string, nowMs: number = Date.now()): void {
  if (loginFailures.size > 5_000) {
    for (const [existingKey, entry] of loginFailures) {
      if (entry.resetAt <= nowMs) loginFailures.delete(existingKey);
    }
  }
  const entry = loginFailures.get(key);
  if (!entry || entry.resetAt <= nowMs) {
    loginFailures.set(key, { failures: 1, resetAt: nowMs + LOGIN_WINDOW_MS });
    return;
  }
  entry.failures += 1;
}

/** Clear the failure counter for a client key (after a successful login). */
export function clearLoginFailures(key: string): void {
  loginFailures.delete(key);
}

/** Test hook: drop all throttle state. */
export function resetLoginThrottle(): void {
  loginFailures.clear();
}
