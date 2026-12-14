import {
  normalizeScheduledAt,
  type FirstCommentStatus,
  type Post,
  type PostStatus,
  type Stats,
} from '@linkedin-poster/render';

interface PostRow {
  id: string;
  markdown: string;
  rendered_text: string;
  char_count: number;
  has_link_card: number;
  link_url: string | null;
  image_url: string | null;
  image_r2_key: string | null;
  linkedin_asset_urn: string | null;
  author_urn: string | null;
  scheduled_at: string;
  status: PostStatus;
  publish_attempts: number | null;
  next_attempt_at: string | null;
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
    image_url: r.image_url ?? null,
    image_r2_key: r.image_r2_key ?? null,
    linkedin_asset_urn: r.linkedin_asset_urn ?? null,
    author_urn: r.author_urn,
    scheduled_at: r.scheduled_at,
    status: r.status,
    publish_attempts: r.publish_attempts ?? 0,
    next_attempt_at: r.next_attempt_at ?? null,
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
  /** Source image URL; null for text and link-card posts. */
  image_url?: string | null;
  author_urn: string | null;
  scheduled_at: string;
  /** Raw first-comment Markdown (null = post without a comment). */
  first_comment: string | null;
  /** The exact comment text posted right after the share (null = no comment). */
  first_comment_text: string | null;
}

/** Post persistence: every query that reads or writes the `posts` table. */
export class PostsStore {
  constructor(private db: D1Database) {}

  // ----- posts -----

  async createPost(data: CreatePostData): Promise<Post> {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    // Defense in depth: the HTTP layer already normalized + validated, but every
    // write path must store the same UTC ISO form the due-query compares against.
    const scheduledAt = normalizeScheduledAt(data.scheduled_at);
    if (!scheduledAt) throw new Error(`Invalid scheduled_at date: ${data.scheduled_at}`);
    await this.db
      .prepare(
        `INSERT INTO posts
          (id, markdown, rendered_text, char_count, has_link_card, link_url, image_url, author_urn,
           scheduled_at, status, first_comment, first_comment_text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
      )
      .bind(
        id,
        data.markdown,
        data.rendered_text,
        data.char_count,
        data.has_link_card ? 1 : 0,
        data.link_url,
        data.image_url ?? null,
        data.author_urn,
        scheduledAt,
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
           ORDER BY CASE status WHEN 'PENDING' THEN 0 WHEN 'POSTING' THEN 0 WHEN 'AUTH_NEEDED' THEN 1 WHEN 'FAILED' THEN 2 ELSE 3 END,
                    scheduled_at ASC`,
        )
        .all<PostRow>();
    }
    return (result.results ?? []).map(rowToPost);
  }

  /**
   * Posts due for a publish attempt: PENDING (or a stale POSTING abandoned by a
   * crashed run, claimed longer ago than `staleBeforeISO`) whose scheduled_at
   * has passed and whose retry backoff has elapsed.
   *
   * The string comparisons are safe because scheduled_at and next_attempt_at
   * are always stored as normalized UTC ISO strings (see `normalizeScheduledAt`).
   */
  async getDuePosts(nowISO: string, staleBeforeISO: string): Promise<Post[]> {
    const result = await this.db
      .prepare(
        `SELECT * FROM posts
         WHERE (status = 'PENDING' OR (status = 'POSTING' AND updated_at <= ?))
           AND scheduled_at <= ?
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
         ORDER BY scheduled_at ASC`,
      )
      .bind(staleBeforeISO, nowISO, nowISO)
      .all<PostRow>();
    return (result.results ?? []).map(rowToPost);
  }

  /**
   * Atomically claim a due post for publishing before any LinkedIn call.
   *
   * The UPDATE is the lock: exactly one concurrent scheduler run sees
   * `meta.changes === 1` for a PENDING row (or for a POSTING row older than the
   * stale-claim cutoff, i.e. abandoned by a crashed run). Everyone else gets
   * false and must not publish.
   */
  async claimForPublish(id: string, nowISO: string, staleBeforeISO: string): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE posts SET status = 'POSTING', updated_at = ?
         WHERE id = ? AND (status = 'PENDING' OR (status = 'POSTING' AND updated_at <= ?))`,
      )
      .bind(nowISO, id, staleBeforeISO)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  /**
   * Record a transient publish failure: back to PENDING with an incremented
   * attempt counter and a backoff, so the scheduler re-picks it later. `FAILED`
   * stays reserved for permanent errors (permanent 4xx, or the retry cap).
   */
  async scheduleRetry(
    id: string,
    attempts: number,
    errorLog: string,
    nextAttemptAtISO: string,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE posts
         SET status = 'PENDING', publish_attempts = ?, error_log = ?, next_attempt_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(attempts, errorLog, nextAttemptAtISO, now, id)
      .run();
  }

  /**
   * Re-enqueue posts parked in AUTH_NEEDED once LinkedIn is reconnected (the
   * OAuth callback calls this after storing the new token), so they publish on
   * the next scheduler run without a manual edit.
   */
  async requeueAuthNeeded(): Promise<number> {
    const now = new Date().toISOString();
    const res = await this.db
      .prepare(
        `UPDATE posts
         SET status = 'PENDING', error_log = NULL, next_attempt_at = NULL, updated_at = ?
         WHERE status = 'AUTH_NEEDED'`,
      )
      .bind(now)
      .run();
    return res.meta?.changes ?? 0;
  }

  /**
   * Update an editable post (Markdown + schedule). Posts that are already
   * POSTED are never modified — this is the "never accidentally republish"
   * guard. Only non-POSTED posts (PENDING / POSTING / FAILED / AUTH_NEEDED) are editable.
   */
  async updatePost(
    id: string,
    data: Partial<CreatePostData>,
  ): Promise<{ post: Post } | { error: string; status: 400 | 404 | 409 }> {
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
    const image_url = data.image_url === undefined ? existing.image_url : data.image_url;
    let scheduled_at = existing.scheduled_at;
    if (data.scheduled_at !== undefined) {
      const normalized = normalizeScheduledAt(data.scheduled_at);
      if (!normalized) {
        return { error: `Invalid scheduled_at date: ${data.scheduled_at}`, status: 400 };
      }
      scheduled_at = normalized;
    }
    const author_urn = data.author_urn === undefined ? existing.author_urn : data.author_urn;
    const first_comment =
      data.first_comment === undefined ? existing.first_comment : data.first_comment;
    const first_comment_text =
      data.first_comment_text === undefined ? existing.first_comment_text : data.first_comment_text;

    await this.db
      .prepare(
        `UPDATE posts
         SET markdown = ?, rendered_text = ?, char_count = ?, has_link_card = ?, link_url = ?,
             image_url = ?, image_r2_key = ?, linkedin_asset_urn = ?, scheduled_at = ?,
             author_urn = ?, first_comment = ?, first_comment_text = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        markdown,
        rendered_text,
        char_count,
        has_link_card ? 1 : 0,
        link_url,
        image_url,
        // A changed image URL invalidates the stored binary and the asset URN.
        image_url === existing.image_url ? existing.image_r2_key : null,
        image_url === existing.image_url ? existing.linkedin_asset_urn : null,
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
   * Record where an image post's binary lives in R2 (before any LinkedIn call,
   * so a retry reuses the stored binary instead of downloading it again).
   */
  async setPostImageKey(id: string, r2Key: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(`UPDATE posts SET image_r2_key = ?, updated_at = ? WHERE id = ?`)
      .bind(r2Key, now, id)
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

  /**
   * Record the LinkedIn asset URN that `shareContent.media` will reference,
   * as soon as the upload registration succeeds.
   */
  async setPostAsset(id: string, assetUrn: string, r2Key: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE posts SET linkedin_asset_urn = ?, image_r2_key = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(assetUrn, r2Key, now, id)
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
    const counts: Record<string, number> = {
      PENDING: 0,
      POSTING: 0,
      POSTED: 0,
      FAILED: 0,
      AUTH_NEEDED: 0,
    };
    for (const r of rows.results ?? []) counts[r.status] = r.c;
    return {
      pending: counts['PENDING'] ?? 0,
      posting: counts['POSTING'] ?? 0,
      posted: counts['POSTED'] ?? 0,
      failed: counts['FAILED'] ?? 0,
      auth_needed: counts['AUTH_NEEDED'] ?? 0,
      posted_today: await this.countPostedOn(today),
      daily_cap: dailyCap,
    };
  }
}
