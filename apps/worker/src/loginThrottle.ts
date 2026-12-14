/**
 * Brute-force throttling for `POST /api/auth/login`.
 *
 * Two layers, both keyed by the client IP (`cf-connecting-ip`):
 *
 *   1. **In-memory, per isolate** (`memoryThrottleStatus` & co.) — cheap, first
 *      line, and lost whenever the isolate restarts.
 *   2. **D1-backed** (`login_attempts` table) — survives isolate restarts and is
 *      shared by every isolate, so the 5-failures/15-minutes limit holds for an
 *      attacker spread over many isolates.
 *
 * A throttled attempt is rejected with `429` + `Retry-After` *before* any
 * password comparison runs (see `POST /api/auth/login` in `routes/auth.ts`).
 *
 * Storage design: **one row per IP with a fixed 15-minute window**
 * (`login_attempts(ip PRIMARY KEY, window_start, failures)`). Chosen over a
 * rolling-rows design (one row per attempt) because a check is a single
 * primary-key read, a failure is a single atomic upsert, and growth is bounded
 * by the number of distinct attacking IPs rather than the number of attempts.
 * Expired rows are pruned opportunistically (at most once per window per
 * isolate) via the `window_start` index.
 *
 * Nothing secret is stored: only the IP, the window start and a counter — never
 * the attempted password or a hash of it.
 *
 * **Fails closed:** if D1 cannot be read, `checkLoginThrottle` reports
 * `unavailable` and the caller must refuse the login (503). Silently skipping
 * the durable layer would let an attacker defeat throttling by making D1
 * unhappy, which is exactly the bypass this table exists to prevent.
 */

import { LOGIN_ATTEMPT_SCHEMA_STATEMENTS } from './db';

/** Failures per window before an IP is locked out. */
export const LOGIN_MAX_FAILURES = 5;
/** Sliding lockout window: 15 minutes. */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

/** Result of a pre-auth throttle check. */
export type LoginThrottleStatus =
  | { status: 'allowed'; failures: number }
  | { status: 'limited'; failures: number; retryAfter: number }
  /** D1 could not be read; the caller must refuse the attempt (fail closed). */
  | { status: 'unavailable' };

// ---------- layer 1: per-isolate memory ----------

interface ThrottleEntry {
  failures: number;
  resetAt: number;
}

const loginFailures = new Map<string, ThrottleEntry>();

/** Remaining lockout from the in-memory layer. `retryAfter` is in seconds (0 = allowed). */
export function memoryThrottleStatus(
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

/** Record one failed login attempt in the in-memory layer. */
export function recordMemoryFailure(key: string, nowMs: number = Date.now()): void {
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

/** Clear the in-memory failure counter for a key (after a successful login). */
export function clearMemoryFailures(key: string): void {
  loginFailures.delete(key);
}

// ---------- layer 2: D1 ----------

const SELECT_ATTEMPT = 'SELECT window_start, failures FROM login_attempts WHERE ip = ?';

/**
 * Atomic increment-or-restart, so concurrent failures cannot lose a count.
 * Bind order: `ip`, `nowMs`, `cutoff`, `cutoff`, `nowMs`.
 */
const RECORD_FAILURE_SQL =
  'INSERT INTO login_attempts (ip, window_start, failures) VALUES (?, ?, 1) ' +
  'ON CONFLICT(ip) DO UPDATE SET ' +
  'failures = CASE WHEN login_attempts.window_start <= ? THEN 1 ELSE login_attempts.failures + 1 END, ' +
  'window_start = CASE WHEN login_attempts.window_start <= ? THEN ? ELSE login_attempts.window_start END';

const CLEAR_IP_SQL = 'DELETE FROM login_attempts WHERE ip = ?';
const PRUNE_SQL = 'DELETE FROM login_attempts WHERE window_start <= ?';

/** The DDL is idempotent, so it runs once per isolate instead of per request. */
let schemaReady = false;
let lastPruneMs = 0;

async function ensureLoginAttemptSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  for (const statement of LOGIN_ATTEMPT_SCHEMA_STATEMENTS) {
    await db.prepare(statement).run();
  }
  schemaReady = true;
}

/** Bound table growth: drop rows whose window has expired, at most once per window. */
async function pruneExpiredAttempts(db: D1Database, nowMs: number): Promise<void> {
  if (lastPruneMs !== 0 && nowMs - lastPruneMs < LOGIN_WINDOW_MS) return;
  lastPruneMs = nowMs;
  try {
    await db.prepare(PRUNE_SQL).bind(nowMs - LOGIN_WINDOW_MS).run();
  } catch {
    // Pruning is housekeeping: a failure here must not block or weaken a check.
  }
}

interface AttemptRow {
  window_start: number;
  failures: number;
}

/**
 * Combined pre-auth check: in-memory first (cheap), then D1 (durable). Returns
 * `unavailable` when D1 cannot be read — the caller must then refuse the login.
 */
export async function checkLoginThrottle(
  db: D1Database,
  key: string,
  nowMs: number = Date.now(),
): Promise<LoginThrottleStatus> {
  const memory = memoryThrottleStatus(key, nowMs);
  if (memory.limited) {
    return { status: 'limited', failures: memory.failures, retryAfter: memory.retryAfter };
  }

  let row: AttemptRow | null;
  try {
    await ensureLoginAttemptSchema(db);
    row = await db.prepare(SELECT_ATTEMPT).bind(key).first<AttemptRow>();
  } catch {
    return { status: 'unavailable' };
  }

  await pruneExpiredAttempts(db, nowMs);

  if (!row) return { status: 'allowed', failures: memory.failures };
  const remainingMs = row.window_start + LOGIN_WINDOW_MS - nowMs;
  // Expired window: the next failure starts a new one (the upsert resets it).
  if (remainingMs <= 0) return { status: 'allowed', failures: 0 };
  if (row.failures >= LOGIN_MAX_FAILURES) {
    return {
      status: 'limited',
      failures: row.failures,
      retryAfter: Math.max(1, Math.ceil(remainingMs / 1000)),
    };
  }
  return { status: 'allowed', failures: Math.max(row.failures, memory.failures) };
}

/**
 * Record one failed login: in-memory counter plus the durable row. A write
 * failure cannot weaken the response (the caller is already answering 401), so
 * it is logged and swallowed rather than turned into a different status.
 */
export async function recordFailedLogin(
  db: D1Database,
  key: string,
  nowMs: number = Date.now(),
): Promise<void> {
  recordMemoryFailure(key, nowMs);
  try {
    await ensureLoginAttemptSchema(db);
    const cutoff = nowMs - LOGIN_WINDOW_MS;
    await db
      .prepare(RECORD_FAILURE_SQL)
      .bind(key, nowMs, cutoff, cutoff, nowMs)
      .run();
    await pruneExpiredAttempts(db, nowMs);
  } catch (error) {
    console.warn('login_throttle_write_failed', { key, error: String(error) });
  }
}

/** Clear both layers after a successful login. */
export async function clearFailedLogins(db: D1Database, key: string): Promise<void> {
  clearMemoryFailures(key);
  try {
    await db.prepare(CLEAR_IP_SQL).bind(key).run();
  } catch (error) {
    // The in-memory counter is already cleared; the durable row will expire on
    // its own within one window.
    console.warn('login_throttle_clear_failed', { key, error: String(error) });
  }
}

// ---------- test hooks ----------

/**
 * Drop all in-memory throttle state (simulates a fresh isolate). D1 is left
 * untouched on purpose, so tests can prove that the durable layer survives.
 */
export function resetLoginThrottle(): void {
  loginFailures.clear();
  lastPruneMs = 0;
}
