import type { Env } from './env';
import { Repo } from './db';
import { createUgcPost } from './linkedin';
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
}

/**
 * Publish due posts. Runs every 15 minutes from the cron trigger; I/O-bound so
 * the free-tier 10ms CPU limit is a non-issue.
 */
export async function runScheduler(env: Env, now: Date = new Date()): Promise<SchedulerResult> {
  const repo = new Repo(env.DB);
  await repo.init();

  const due = await repo.getDuePosts(now.toISOString());
  const result: SchedulerResult = { posted: 0, failed: 0, authNeeded: 0, skipped: 0 };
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
    try {
      const { urn } = await createUgcPost(
        auth.accessToken,
        auth.personUrn,
        post.rendered_text,
        post.link_url,
      );
      await repo.markPosted(post.id, urn, urn, now.toISOString());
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
    }
  }

  return result;
}
