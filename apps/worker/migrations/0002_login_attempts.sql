-- Durable brute-force throttle for POST /api/auth/login.
--
-- Applied idempotently at runtime (src/db.ts LOGIN_ATTEMPT_SCHEMA_STATEMENTS,
-- ensured by src/loginThrottle.ts); this file is the authoritative reference and
-- is what `pnpm exec wrangler d1 migrations apply` runs for production:
--   cd apps/worker
--   pnpm exec wrangler d1 migrations apply linkedin-poster-db --local    # local dev D1
--   pnpm exec wrangler d1 migrations apply linkedin-poster-db --remote   # production D1
--
-- Design: one row per client IP with a fixed 15-minute window. A check is a
-- single primary-key read, a failed attempt is a single atomic upsert, and the
-- table grows with the number of distinct attacking IPs rather than the number
-- of attempts (a rolling-rows design would need one row per attempt plus an
-- aggregate on every check). Expired rows are pruned opportunistically by
-- src/loginThrottle.ts, using the window_start index below.
--
-- Nothing secret is stored here: no password, and no hash of it.

CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  failures INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_window_start ON login_attempts (window_start);
