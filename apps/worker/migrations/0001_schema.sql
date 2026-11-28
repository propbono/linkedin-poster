-- D1 schema for the LinkedIn poster worker.
-- Applied idempotently at worker startup (see src/db.ts SCHEMA_STATEMENTS); this
-- file is the authoritative reference and can also be applied with
-- `pnpm exec wrangler d1 migrations apply linkedin-poster-db` for production.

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
