-- destructive-approved: drops the unused `oauth_states` table, replaced by
-- stateless HMAC-signed OAuth state; applied before the migration guard existed.
-- Drop the now-unused `oauth_states` table.
--
-- The OAuth `state` became stateless (HMAC-signed, see src/oauth.ts), so the
-- public `GET /api/auth/login` performs no D1 writes and the table created by
-- migration 0001 is no longer read or written. Fresh databases never get the
-- table (`SCHEMA_STATEMENTS` in src/db.ts has no `oauth_states`); this migration
-- removes it from databases that applied 0001.
--
-- Destructive but idempotent (DROP TABLE IF EXISTS). Apply once:
--   cd apps/worker
--   pnpm exec wrangler d1 migrations apply linkedin-poster-db --local    # local dev D1
--   pnpm exec wrangler d1 migrations apply linkedin-poster-db --remote   # production D1

DROP TABLE IF EXISTS oauth_states;
