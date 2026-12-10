import type { Env } from './env';
import { Repo } from './db';
import { createComment, createUgcPost } from './linkedin';
import { publishImagePost } from './media';
import { decryptToken } from './crypto';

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
 */
export async function runScheduler(env: Env, now: Date = new Date()): Promise<SchedulerResult> {
  const repo = new Repo(env.DB);
  await repo.init();

  const due = await repo.getDuePosts(now.toISOString());
  const result: SchedulerResult = {
    posted: 0,
    failed: 0,
    authNeeded: 0,
    skipped: 0,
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
    if (!auth || !auth.accessToken || !auth.personUrn) {
      await repo.setStatus(post.id, 'AUTH_NEEDED', 'LinkedIn not connected');
      result.authNeeded++;
      continue;
    }
    // Publish the share. Everything here is the pre-existing publish path — the
    // first comment deliberately lives OUTSIDE this try/catch so its failure can
    // never reach the FAILED/AUTH_NEEDED branches below.
    let postUrn: string;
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
        await repo.markPosted(post.id, res.id, res.urn, now.toISOString());
      } else {
        const { urn } = await createUgcPost(
          auth.accessToken,
          auth.personUrn,
          post.rendered_text,
          post.link_url,
        );
        postUrn = urn;
        await repo.markPosted(post.id, urn, urn, now.toISOString());
      }
      result.posted++;
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      if (status === 401 || status === 403) {
        await repo.setStatus(post.id, 'AUTH_NEEDED', 'LinkedIn token expired or revoked');
        result.authNeeded++;
      } else {
        await repo.setStatus(post.id, 'FAILED', (err as Error).message);
        result.failed++;
      }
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
