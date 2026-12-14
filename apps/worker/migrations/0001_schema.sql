-- Initial D1 schema for the LinkedIn poster worker (migration 0001).
-- Forward-only history: later migrations add or drop tables and columns
-- (0002_login_attempts, 0003_media, 0004_first_comment, 0005_drop_oauth_states).
-- The live, authoritative schema is `SCHEMA_STATEMENTS` in src/db.ts, which also
-- applies idempotently at worker startup. This file is the 0001 migration and is
-- applied with `pnpm exec wrangler d1 migrations apply linkedin-poster-db`.

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  markdown TEXT NOT NULL,
  rendered_text TEXT NOT NULL,
  char_count INTEGER NOT NULL,
  has_link_card INTEGER NOT NULL DEFAULT 0,
  link_url TEXT,
  author_urn TEXT,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  linkedin_post_id TEXT,
  linkedin_post_urn TEXT,
  error_log TEXT,
  posted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_posts_status_scheduled ON posts (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_posts_posted_at ON posts (posted_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
