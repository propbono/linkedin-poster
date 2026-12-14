import type { Env } from './env';
import { Repo } from './db';
import { createComment, createUgcPost } from './linkedin';
import { publishImagePost } from './media';
import { decryptToken } from './crypto';
import { isTransientHttpStatus } from './errors';

/**
 * A POSTING claim older than this is treated as abandoned (a crashed or timed
 * out run) and may be reclaimed by a later run, so a post can never be stranded
 * in POSTING forever.
 */
export const CLAIM_STALE_MS = 10 * 60 * 1000;

/** Transient failures tolerated before a post is marked FAILED. */
export const MAX_PUBLISH_ATTEMPTS = 5;

/** First retry delay; doubles per attempt (5m, 10m, 20m, 40m). */
export const RETRY_BASE_DELAY_MS = 5 * 60 * 1000;

/** Backoff before the next attempt after `attempt` transient failures (1-based). */
export function retryDelayMs(attempt: number): number {
  return RETRY_BASE_DELAY_MS * 2 ** Math.min(Math.max(attempt - 1, 0), 4);
}

export type PublishFailure = 'auth' | 'retryable' | 'permanent';

/**
 * Decide what a publish error means for the post:
 *  - auth: 401/403 -> AUTH_NEEDED (re-enqueued when LinkedIn is reconnected).
 *  - retryable: 408/425/429, 5xx, timeouts and network errors -> PENDING with
 *    an attempt counter and backoff so a blip cannot kill the post.
 *  - permanent: any other 4xx (400/413/422, ...) or a local error explicitly
 *    marked non-retryable (unsupported image, missing R2 binding) -> FAILED.
 */
export function classifyPublishError(err: unknown): PublishFailure {
  const e = err as (Error & { status?: number; retryable?: boolean }) | null;
  const status = e?.status;
  if (status === 401 || status === 403) return 'auth';
  if (typeof e?.retryable === 'boolean') return e.retryable ? 'retryable' : 'permanent';
  if (typeof status === 'number') return isTransientHttpStatus(status) ? 'retryable' : 'permanent';
  return 'retryable';
}

export interface AuthState {
  accessToken: string;
  personUrn: string;
  name: string | null;
  tokenExpiresAt: string | null;
  connectedAt: string | null;
}

/** Read the LinkedIn auth state (token decrypted from the encrypted D1 blob). */
export async function getAuthState(
  repo: Repo,
  encryptionKey: string,
): Promise<AuthState | null> {
  const raw = await repo.getSetting<{
    access_token_ciphertext?: string;
    person_urn?: string;
    name?: string | null;
    token_expires_at?: string | null;
    connected_at?: string | null;
  }>('auth');
  if (!raw?.access_token_ciphertext) return null;
  try {
    return {
      accessToken: await decryptToken(encryptionKey, raw.access_token_ciphertext),
      personUrn: raw.person_urn ?? '',
      name: raw.name ?? null,
      tokenExpiresAt: raw.token_expires_at ?? null,
      connectedAt: raw.connected_at ?? null,
    };
  } catch {
    return null;
  }
}

export interface SchedulerResult {
  posted: number;
  failed: number;
  authNeeded: number;
  skipped: number;
  /** Posts left PENDING with a backoff after a transient error. */
  retried: number;
  /** First comments published (subset of `posted`). */
  commentsPosted: number;
  /** First comments that failed after a successful publish. Never counted as `failed`. */
  commentsFailed: number;
}

/**
 * Publish due posts. Runs every 15 minutes from the cron trigger; I/O-bound so
 * the free-tier 10ms CPU limit is a non-issue.
 *
 * Text-only and link-card posts keep their single `ugcPosts` call. Posts with an
 * `image_url` run the media pipeline instead (download → R2 → register → upload
 * → share, see `media.ts`). Either way the post becomes POSTED only after the
 * share call succeeds, so a failed image post never looks published.
 *
 * Concurrency: each post is atomically claimed (`PENDING` → `POSTING`) before
 * any LinkedIn call, so overlapping cron/manual runs cannot double-post. A
 * `POSTING` row older than `CLAIM_STALE_MS` is treated as abandoned and may be
 * reclaimed. Transient failures (408/425/429, 5xx, network errors) go back to
 * `PENDING` with `publish_attempts` + `next_attempt_at` backoff, up to
 * `MAX_PUBLISH_ATTEMPTS`; only permanent 4xx (and the cap) become `FAILED`.
 */
export async function runScheduler(env: Env, now: Date = new Date()): Promise<SchedulerResult> {
  const repo = new Repo(env.DB);
  await repo.init();

  const nowISO = now.toISOString();
  const staleBeforeISO = new Date(now.getTime() - CLAIM_STALE_MS).toISOString();
  const due = await repo.getDuePosts(nowISO, staleBeforeISO);
  const result: SchedulerResult = {
    posted: 0,
    failed: 0,
    authNeeded: 0,
    skipped: 0,
    retried: 0,
    commentsPosted: 0,
    commentsFailed: 0,
  };
  if (due.length === 0) return result;

  const cap = Number(env.DEFAULT_DAILY_CAP || '5');
  const dayKey = now.toISOString().slice(0, 10);
  const postedToday = await repo.countPostedOn(dayKey);
  const remaining = Math.max(0, cap - postedToday);

  const auth = await getAuthState(repo, env.TOKEN_ENCRYPTION_KEY);

  for (const post of due) {
    if (result.posted >= remaining) {
      result.skipped++;
      continue; // leave PENDING; it will be picked up on a later run/day
    }
    // Claim before publishing: two overlapping runs can both read the same
    // PENDING row, but the atomic UPDATE lets only one of them flip it to
    // POSTING. If the claim did not match (another run owns it, or it was
    // posted/edited meanwhile) this run must not touch LinkedIn.
    const claimed = await repo.claimForPublish(post.id, nowISO, staleBeforeISO);
    if (!claimed) {
      result.skipped++;
      continue;
    }
    if (!auth || !auth.accessToken || !auth.personUrn) {
      await repo.setStatus(post.id, 'AUTH_NEEDED', 'LinkedIn not connected');
      result.authNeeded++;
      continue;
    }
    // Publish the share. The share call is the point of no return: once it
    // succeeds the post is live on LinkedIn, so the post-share bookkeeping below
    // lives outside this try/catch and can never send the post back to PENDING.
    let postUrn: string;
    let linkedinPostId: string;
    try {
      if (post.image_url) {
        const res = await publishImagePost(env, {
          postId: post.id,
          accessToken: auth.accessToken,
          ownerUrn: auth.personUrn,
          text: post.rendered_text,
          imageUrl: post.image_url,
          r2Key: post.image_r2_key,
          // Persist the R2 key as soon as the binary is stored, and the asset
          // URN as soon as the upload registration succeeds.
          onStoredImage: (r2Key) => repo.setPostImageKey(post.id, r2Key),
          onAssetRegistered: (assetUrn, r2Key) => repo.setPostAsset(post.id, assetUrn, r2Key),
        });
        postUrn = res.urn;
        linkedinPostId = res.id;
      } else {
        const { urn } = await createUgcPost(
          auth.accessToken,
          auth.personUrn,
          post.rendered_text,
          post.link_url,
        );
        postUrn = urn;
        linkedinPostId = urn;
      }
    } catch (err) {
      const failure = classifyPublishError(err);
      const message = (err as Error).message;
      if (failure === 'auth') {
        await repo.setStatus(post.id, 'AUTH_NEEDED', 'LinkedIn token expired or revoked');
        result.authNeeded++;
      } else if (failure === 'retryable') {
        const attempts = (post.publish_attempts ?? 0) + 1;
        if (attempts >= MAX_PUBLISH_ATTEMPTS) {
          await repo.setStatus(post.id, 'FAILED', `Gave up after ${attempts} attempts: ${message}`);
          result.failed++;
        } else {
          const nextAttemptAt = new Date(now.getTime() + retryDelayMs(attempts)).toISOString();
          await repo.scheduleRetry(post.id, attempts, message, nextAttemptAt);
          result.retried++;
        }
      } else {
        await repo.setStatus(post.id, 'FAILED', message);
        result.failed++;
      }
      continue;
    }

    // The share is live: record it locally. This D1 write is bookkeeping only and
    // must never trigger a republish, so a failure here marks the post FAILED
    // (terminal) instead of returning it to PENDING.
    try {
      await repo.markPosted(post.id, linkedinPostId, postUrn, now.toISOString());
      result.posted++;
    } catch (err) {
      result.failed++;
      await repo
        .setStatus(post.id, 'FAILED', `Shared but failed to record the post: ${(err as Error).message}`)
        .catch(() => undefined);
      continue;
    }

    // First comment (optional). The post is already durably POSTED, so this block
    // may only ever write `first_comment_*` columns: no status change, no
    // republish, no retry of the share. A comment failure is recorded on the post
    // and the scheduler moves on.
    if (post.first_comment_text) {
      try {
        const comment = await createComment(
          auth.accessToken,
          auth.personUrn,
          postUrn,
          post.first_comment_text,
        );
        await repo.markCommentPosted(post.id, comment.id || null, now.toISOString());
        result.commentsPosted++;
      } catch (err) {
        result.commentsFailed++;
        // Best-effort: if D1 also fails here the post still stays POSTED, which
        // is the invariant that matters.
        await repo
          .markCommentFailed(post.id, (err as Error).message)
          .catch(() => undefined);
      }
    }
  }

  return result;
}
