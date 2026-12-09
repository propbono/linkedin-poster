-- Image attachments for posts.
--
-- Additive only: three nullable columns on `posts`, no rewrites, no reorders.
-- A post with an image stores the *source* URL, the R2 key of the binary and
-- the LinkedIn digitalmedia asset URN returned by the upload registration.
-- Binaries live in the R2 `MEDIA` bucket (see wrangler.toml), never in D1.
--
-- Runtime applies the same columns idempotently (`POST_MEDIA_COLUMN_STATEMENTS`
-- in src/db.ts, tolerant of "duplicate column name" on an upgraded database);
-- this file is the authoritative reference and is what
-- `pnpm exec wrangler d1 migrations apply` runs:
--   cd apps/worker
--   pnpm exec wrangler d1 migrations apply linkedin-poster-db --local    # local dev D1
--   pnpm exec wrangler d1 migrations apply linkedin-poster-db --remote   # production D1
--
-- Columns:
--   image_url           - absolute http(s) URL of the source image, or NULL
--   image_r2_key        - R2 key of the stored binary, or NULL until downloaded
--   linkedin_asset_urn  - urn:li:digitalmediaAsset:… from registerUpload, or NULL
--
-- `linkedin_asset_urn` is recorded as soon as registration succeeds, so a post
-- that fails at the binary-upload or share step still shows which asset it
-- tried to use. Such a post is never marked POSTED.

ALTER TABLE posts ADD COLUMN image_url TEXT;
ALTER TABLE posts ADD COLUMN image_r2_key TEXT;
ALTER TABLE posts ADD COLUMN linkedin_asset_urn TEXT;
