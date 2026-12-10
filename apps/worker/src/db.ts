import {
  DEFAULT_SETTINGS,
  type FirstCommentStatus,
  type Post,
  type PostStatus,
  type Stats,
  type UserSettings,
} from '@linkedin-poster/render';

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
  'CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, markdown TEXT NOT NULL, rendered_text TEXT NOT NULL, char_count INTEGER NOT NULL, has_link_card INTEGER NOT NULL DEFAULT 0, link_url TEXT, author_urn TEXT, scheduled_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT \'PENDING\', linkedin_post_id TEXT, linkedin_post_urn TEXT, error_log TEXT, posted_at TEXT, first_comment TEXT, first_comment_text TEXT, first_comment_status TEXT, first_comment_error TEXT, first_comment_id TEXT, first_comment_posted_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_posts_status_scheduled ON posts (status, scheduled_at)',
  'CREATE INDEX IF NOT EXISTS idx_posts_posted_at ON posts (posted_at)',
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)',
  ...LOGIN_ATTEMPT_SCHEMA_STATEMENTS,
];

/**
 * Additive column migrations for databases created before the column existed
 * (a `CREATE TABLE IF NOT EXISTS` never alters an existing table). Authoritative
 * copy: `migrations/0004_first_comment.sql`.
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
];

interface PostRow {
  id: string;
  markdown: string;
  rendered_text: string;
  char_count: number;
  has_link_card: number;
  link_url: string | null;
  author_urn: string | null;
  scheduled_at: string;
  status: PostStatus;
  linkedin_post_id: string | null;
  linkedin_post_urn: string | null;
  error_log: string | null;
  posted_at: string | null;
  first_comment: string | null;
  first_comment_text: string | null;
  first_comment_status: FirstCommentStatus | null;
  first_comment_error: string | null;
  first_comment_id: string | null;
  first_comment_posted_at: string | null;
  created_at: string;
  updated_at: string;
}

function rowToPost(r: PostRow): Post {
  return {
    id: r.id,
    markdown: r.markdown,
    rendered_text: r.rendered_text,
    char_count: r.char_count,
    has_link_card: r.has_link_card === 1,
    link_url: r.link_url,
    author_urn: r.author_urn,
    scheduled_at: r.scheduled_at,
    status: r.status,
    linkedin_post_id: r.linkedin_post_id,
    linkedin_post_urn: r.linkedin_post_urn,
    error_log: r.error_log,
    posted_at: r.posted_at,
    first_comment: r.first_comment ?? null,
    first_comment_text: r.first_comment_text ?? null,
    first_comment_status: r.first_comment_status ?? null,
    first_comment_error: r.first_comment_error ?? null,
    first_comment_id: r.first_comment_id ?? null,
    first_comment_posted_at: r.first_comment_posted_at ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export interface CreatePostData {
  markdown: string;
  rendered_text: string;
  char_count: number;
  has_link_card: boolean;
  link_url: string | null;
  author_urn: string | null;
  scheduled_at: string;
  /** Raw first-comment Markdown (null = post without a comment). */
  first_comment: string | null;
  /** The exact comment text posted right after the share (null = no comment). */
  first_comment_text: string | null;
}

/** Small typed repository over the D1 database. */
export class Repo {
  constructor(private db: D1Database) {}

  async init(): Promise<void> {
    for (const stmt of SCHEMA_STATEMENTS) {
      await this.db.prepare(stmt).run();
    }
    await this.applyMissingPostColumns();
  }

  private async applyMissingPostColumns(): Promise<void> {
    const tableInfo = await this.db
      .prepare('PRAGMA table_info(posts)')
      .all<{ name: string }>();
    const existing = new Set((tableInfo.results ?? []).map((row) => row.name));
    for (const stmt of POST_COLUMN_MIGRATIONS) {
      const column = /ADD COLUMN\s+(\w+)/i.exec(stmt)?.[1];
      if (column && existing.has(column)) continue;
      await this.db.prepare(stmt).run();
    }
  }

  // ----- posts -----

  async createPost(data: CreatePostData): Promise<Post> {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    await this.db
      .prepare(
        `INSERT INTO posts
          (id, markdown, rendered_text, char_count, has_link_card, link_url, author_urn,
           scheduled_at, status, first_comment, first_comment_text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
      )
      .bind(
        id,
        data.markdown,
        data.rendered_text,
        data.char_count,
        data.has_link_card ? 1 : 0,
        data.link_url,
        data.author_urn,
        data.scheduled_at,
        data.first_comment ?? null,
        data.first_comment_text ?? null,
        now,
        now,
      )
      .run();
    return (await this.getPost(id))!;
  }

  async getPost(id: string): Promise<Post | null> {
    const row = await this.db
      .prepare(`SELECT * FROM posts WHERE id = ?`)
      .bind(id)
      .first<PostRow>();
    return row ? rowToPost(row) : null;
  }

  async listPosts(status?: PostStatus): Promise<Post[]> {
    let result;
    if (status) {
      result = await this.db
        .prepare(`SELECT * FROM posts WHERE status = ? ORDER BY scheduled_at ASC`)
        .bind(status)
        .all<PostRow>();
    } else {
      result = await this.db
        .prepare(
          `SELECT * FROM posts
           ORDER BY CASE status WHEN 'PENDING' THEN 0 WHEN 'AUTH_NEEDED' THEN 1 WHEN 'FAILED' THEN 2 ELSE 3 END,
                    scheduled_at ASC`,
        )
        .all<PostRow>();
    }
    return (result.results ?? []).map(rowToPost);
  }

  /** Posts that are due: PENDING and scheduled_at <= now. */
  async getDuePosts(nowISO: string): Promise<Post[]> {
    const result = await this.db
      .prepare(`SELECT * FROM posts WHERE status = 'PENDING' AND scheduled_at <= ? ORDER BY scheduled_at ASC`)
      .bind(nowISO)
      .all<PostRow>();
    return (result.results ?? []).map(rowToPost);
  }

  /**
   * Update an editable post (Markdown + schedule). Posts that are already
   * POSTED are never modified — this is the "never accidentally republish"
   * guard. Only PENDING / FAILED / AUTH_NEEDED posts are editable.
   */
  async updatePost(
    id: string,
    data: Partial<CreatePostData>,
  ): Promise<{ post: Post } | { error: string; status: 404 | 409 }> {
    const existing = await this.getPost(id);
    if (!existing) return { error: 'Post not found', status: 404 };
    if (existing.status === 'POSTED') {
      return { error: 'Posted posts cannot be edited (would risk republishing)', status: 409 };
    }

    const now = new Date().toISOString();
    const markdown = data.markdown ?? existing.markdown;
    const rendered_text = data.rendered_text ?? existing.rendered_text;
    const char_count = data.char_count ?? existing.char_count;
    const has_link_card = data.has_link_card ?? existing.has_link_card;
    const link_url = data.link_url === undefined ? existing.link_url : data.link_url;
    const scheduled_at = data.scheduled_at ?? existing.scheduled_at;
    const author_urn = data.author_urn === undefined ? existing.author_urn : data.author_urn;
    const first_comment =
      data.first_comment === undefined ? existing.first_comment : data.first_comment;
    const first_comment_text =
      data.first_comment_text === undefined ? existing.first_comment_text : data.first_comment_text;

    await this.db
      .prepare(
        `UPDATE posts
         SET markdown = ?, rendered_text = ?, char_count = ?, has_link_card = ?, link_url = ?,
             scheduled_at = ?, author_urn = ?, first_comment = ?, first_comment_text = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        markdown,
        rendered_text,
        char_count,
        has_link_card ? 1 : 0,
        link_url,
        scheduled_at,
        author_urn,
        first_comment,
        first_comment_text,
        now,
        id,
      )
      .run();

    return { post: (await this.getPost(id))! };
  }

  /** Delete a post. Posted posts are kept for history and cannot be removed. */
  async deletePost(id: string): Promise<{ ok: boolean } | { error: string; status: 404 | 409 }> {
    const existing = await this.getPost(id);
    if (!existing) return { error: 'Post not found', status: 404 };
    if (existing.status === 'POSTED') {
      return { error: 'Posted posts are kept for history and cannot be removed', status: 409 };
    }
    await this.db.prepare(`DELETE FROM posts WHERE id = ?`).bind(id).run();
    return { ok: true };
  }

  async setStatus(id: string, status: PostStatus, errorLog: string | null): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(`UPDATE posts SET status = ?, error_log = ?, updated_at = ? WHERE id = ?`)
      .bind(status, errorLog, now, id)
      .run();
  }

  async markPosted(id: string, linkedinPostId: string, urn: string, atISO: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE posts
         SET status = 'POSTED', linkedin_post_id = ?, linkedin_post_urn = ?, posted_at = ?,
             error_log = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .bind(linkedinPostId, urn, atISO, atISO, id)
      .run();
  }

  /**
   * Record a successful first comment. Only the `first_comment_*` columns are
   * touched, so the post's published state cannot be affected.
   */
  async markCommentPosted(id: string, commentId: string | null, atISO: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE posts
         SET first_comment_status = 'POSTED', first_comment_error = NULL, first_comment_id = ?,
             first_comment_posted_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(commentId, atISO, atISO, id)
      .run();
  }

  /**
   * Record a failed first comment. Deliberately scoped to POSTED rows and to the
   * `first_comment_*` columns: a comment failure must never change `status`
   * (that would let the scheduler republish the share) or `error_log`.
   */
  async markCommentFailed(id: string, error: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE posts
         SET first_comment_status = 'FAILED', first_comment_error = ?, updated_at = ?
         WHERE id = ? AND status = 'POSTED'`,
      )
      .bind(error, now, id)
      .run();
  }

  async countPostedOn(dateKey: string): Promise<number> {
    const result = await this.db
      .prepare(`SELECT COUNT(*) AS c FROM posts WHERE status = 'POSTED' AND substr(posted_at, 1, 10) = ?`)
      .bind(dateKey)
      .first<{ c: number }>();
    return result?.c ?? 0;
  }

  async stats(dailyCap: number): Promise<Stats> {
    const today = new Date().toISOString().slice(0, 10);
    const rows = await this.db
      .prepare(`SELECT status, COUNT(*) AS c FROM posts GROUP BY status`)
      .all<{ status: PostStatus; c: number }>();
    const counts: Record<string, number> = { PENDING: 0, POSTED: 0, FAILED: 0, AUTH_NEEDED: 0 };
    for (const r of rows.results ?? []) counts[r.status] = r.c;
    return {
      pending: counts['PENDING'] ?? 0,
      posted: counts['POSTED'] ?? 0,
      failed: counts['FAILED'] ?? 0,
      auth_needed: counts['AUTH_NEEDED'] ?? 0,
      posted_today: await this.countPostedOn(today),
      daily_cap: dailyCap,
    };
  }

  // ----- settings -----

  async getSetting<T = string>(key: string): Promise<T | null> {
    const row = await this.db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first<{ value: string }>();
    if (!row) return null;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return row.value as unknown as T;
    }
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    const now = new Date().toISOString();
    const json = typeof value === 'string' ? value : JSON.stringify(value);
    await this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(key, json, now)
      .run();
  }

  async getSettings(): Promise<UserSettings> {
    const stored = await this.getSetting<UserSettings>('prefs');
    return stored ? { ...DEFAULT_SETTINGS, ...stored } : { ...DEFAULT_SETTINGS };
  }

  // ----- oauth states -----

  async createOAuthState(state: string, ttlSeconds: number): Promise<void> {
    const now = Date.now();
    await this.db
      .prepare(`INSERT INTO oauth_states (state, created_at, expires_at) VALUES (?, ?, ?)`)
      .bind(state, new Date(now).toISOString(), new Date(now + ttlSeconds * 1000).toISOString())
      .run();
  }

  async consumeOAuthState(state: string): Promise<boolean> {
    const row = await this.db
      .prepare(`SELECT expires_at FROM oauth_states WHERE state = ?`)
      .bind(state)
      .first<{ expires_at: string }>();
    if (!row) return false;
    await this.db.prepare(`DELETE FROM oauth_states WHERE state = ?`).bind(state).run();
    return new Date(row.expires_at).getTime() > Date.now();
  }
}
