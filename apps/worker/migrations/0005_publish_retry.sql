-- Publish claim + retry bookkeeping for posts.
--
-- Additive only: two nullable/defaulted columns on `posts`, no rewrites.
--
--   publish_attempts  - transient publish failures so far (0 = never retried);
--                       the scheduler backs off and gives up (status FAILED)
--                       once it reaches MAX_PUBLISH_ATTEMPTS.
--   next_attempt_at   - earliest time the next retry may run (NULL = due as soon
--                       as scheduled_at has passed).
--
-- The claim-before-publish lock needs no extra column: it reuses `status`
-- ('PENDING' -> 'POSTING') and `updated_at` (a POSTING row whose updated_at is
-- older than the stale-claim window is treated as abandoned and reclaimed).
--
-- Runtime applies the same columns idempotently (`POST_COLUMN_MIGRATIONS` in
-- src/db.ts, which reads PRAGMA table_info(posts) and only alters missing
-- columns); this file is the authoritative reference and is what
-- `pnpm exec wrangler d1 migrations apply` runs:
--   cd apps/worker
--   pnpm exec wrangler d1 migrations apply linkedin-poster-db --local    # local dev D1
--   pnpm exec wrangler d1 migrations apply linkedin-poster-db --remote   # production D1

ALTER TABLE posts ADD COLUMN publish_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN next_attempt_at TEXT;
