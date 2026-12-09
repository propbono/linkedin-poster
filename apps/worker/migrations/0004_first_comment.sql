-- Optional first comment: one comment published under a post right after the
-- share. Additive only — no existing column is rewritten, and the columns are
-- nullable so every existing row keeps meaning "no first comment".
--
-- Comment outcome is stored separately from the post's publish state
-- (`status` / `error_log`) on purpose: a failed comment must never make a
-- published post look failed, or the scheduler would republish it.
--
-- Runtime fallback: `Repo.init()` applies the same statements from
-- `POST_COLUMN_MIGRATIONS` in src/db.ts (best-effort, ignoring the
-- "duplicate column name" error on a second run).

ALTER TABLE posts ADD COLUMN first_comment TEXT;
ALTER TABLE posts ADD COLUMN first_comment_text TEXT;
ALTER TABLE posts ADD COLUMN first_comment_status TEXT;
ALTER TABLE posts ADD COLUMN first_comment_error TEXT;
ALTER TABLE posts ADD COLUMN first_comment_id TEXT;
ALTER TABLE posts ADD COLUMN first_comment_posted_at TEXT;
