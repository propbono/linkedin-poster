/**
 * Durable brute-force throttle table (see `migrations/0002_login_attempts.sql`
 * and `src/loginThrottle.ts`). Kept separate because the login route ensures it
 * on its own, without running the whole schema.
 */
export const LOGIN_ATTEMPT_SCHEMA_STATEMENTS = [
  'CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT PRIMARY KEY, window_start INTEGER NOT NULL, failures INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_login_attempts_window_start ON login_attempts (window_start)',
];

export const SCHEMA_STATEMENTS = [
  'CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, markdown TEXT NOT NULL, rendered_text TEXT NOT NULL, char_count INTEGER NOT NULL, has_link_card INTEGER NOT NULL DEFAULT 0, link_url TEXT, image_url TEXT, image_r2_key TEXT, linkedin_asset_urn TEXT, author_urn TEXT, scheduled_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT \'PENDING\', publish_attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, linkedin_post_id TEXT, linkedin_post_urn TEXT, error_log TEXT, posted_at TEXT, first_comment TEXT, first_comment_text TEXT, first_comment_status TEXT, first_comment_error TEXT, first_comment_id TEXT, first_comment_posted_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_posts_status_scheduled ON posts (status, scheduled_at)',
  'CREATE INDEX IF NOT EXISTS idx_posts_posted_at ON posts (posted_at)',
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)',
  // No `oauth_states` table: the OAuth state is stateless (HMAC-signed, see
  // `oauth.ts`), so the public OAuth start route performs no D1 writes.
  ...LOGIN_ATTEMPT_SCHEMA_STATEMENTS,
];

/**
 * Additive column migrations for databases created before the column existed
 * (a `CREATE TABLE IF NOT EXISTS` never alters an existing table). Authoritative
 * copies: `migrations/0004_first_comment.sql` (first comment) and
 * `migrations/0005_publish_retry.sql` (claim/retry bookkeeping).
 *
 * SQLite has no `ADD COLUMN IF NOT EXISTS`, so `Repo.init()` reads the live
 * schema (`PRAGMA table_info(posts)`) and only runs the ALTER for a column
 * that is actually missing. Never make these destructive.
 */
export const POST_COLUMN_MIGRATIONS = [
  'ALTER TABLE posts ADD COLUMN first_comment TEXT',
  'ALTER TABLE posts ADD COLUMN first_comment_text TEXT',
  'ALTER TABLE posts ADD COLUMN first_comment_status TEXT',
  'ALTER TABLE posts ADD COLUMN first_comment_error TEXT',
  'ALTER TABLE posts ADD COLUMN first_comment_id TEXT',
  'ALTER TABLE posts ADD COLUMN first_comment_posted_at TEXT',
  'ALTER TABLE posts ADD COLUMN publish_attempts INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE posts ADD COLUMN next_attempt_at TEXT',
];

/**
 * Image-attachment columns (see `migrations/0003_media.sql`). The `CREATE TABLE`
 * above already has them for a fresh database; these `ALTER`s upgrade a database
 * created before 0003. D1 has no `ADD COLUMN IF NOT EXISTS`, so `init()` runs
 * them and swallows the "duplicate column name" error.
 */
export const POST_MEDIA_COLUMN_STATEMENTS = [
  'ALTER TABLE posts ADD COLUMN image_url TEXT',
  'ALTER TABLE posts ADD COLUMN image_r2_key TEXT',
  'ALTER TABLE posts ADD COLUMN linkedin_asset_urn TEXT',
];
