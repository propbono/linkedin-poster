import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeScheduledAt } from '@linkedin-poster/render';
import type { Env } from '../src/env';
import { app } from '../src/index';
import { createSessionToken } from '../src/auth';
import { encryptToken } from '../src/crypto';
import { createOAuthState } from '../src/oauth';
import {
  CLAIM_STALE_MS,
  MAX_PUBLISH_ATTEMPTS,
  RETRY_BASE_DELAY_MS,
  runScheduler,
} from '../src/scheduler';
import { createPostDB, makeEnv, type FakePostRow } from './helpers';

/**
 * Scheduler hardening (bug-hunt findings 1, 3 and 4):
 *  - claim before publishing so overlapping runs cannot double-post,
 *  - normalize scheduled_at to UTC ISO at write time,
 *  - transient errors stay retryable (bounded) and AUTH_NEEDED re-enqueues on
 *    reconnect.
 *
 * Plus regression checks for the daily cap and the never-republish guard.
 */

const executionCtx = {} as ExecutionContext;
const PERSON_URN = 'urn:li:person:abc123';
const SHARE_URN = 'urn:li:share:7000000000000000000';
const ENCRYPTION_KEY = 'test-encryption-key-0123456789abcdef';
const NOW = new Date('2026-12-01T10:00:00Z');

interface RecordedCall {
  url: string;
  method: string;
  body: string | undefined;
}

let calls: RecordedCall[] = [];

type ShareHandler = () => Response | Promise<Response>;

/** Stub fetch: record every call, dispatch ugcPosts to `onShare`, OAuth to `onToken`. */
function stubFetch(opts: { onShare?: ShareHandler; onToken?: () => Response } = {}) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url.includes('/v2/ugcPosts')) {
      return (opts.onShare ?? (() => shareResponse()))();
    }
    if (url.includes('oauth/v2/accessToken')) {
      if (!opts.onToken) throw new Error('unexpected token exchange');
      return opts.onToken();
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

function shareResponse(urn = SHARE_URN): Response {
  return new Response(JSON.stringify({ id: urn }), {
    status: 201,
    headers: { 'x-restli-id': urn },
  });
}

const shareCalls = () => calls.filter((c) => c.url.includes('/v2/ugcPosts'));

function postRow(overrides: Partial<FakePostRow> = {}): FakePostRow {
  return {
    id: 'post-1',
    markdown: '# Body',
    rendered_text: 'Body',
    char_count: 4,
    has_link_card: 0,
    link_url: null,
    image_url: null,
    image_r2_key: null,
    linkedin_asset_urn: null,
    author_urn: PERSON_URN,
    scheduled_at: '2026-12-01T09:00:00Z',
    status: 'PENDING',
    publish_attempts: 0,
    next_attempt_at: null,
    linkedin_post_id: null,
    linkedin_post_urn: null,
    error_log: null,
    posted_at: null,
    first_comment: null,
    first_comment_text: null,
    first_comment_status: null,
    first_comment_error: null,
    first_comment_id: null,
    first_comment_posted_at: null,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

async function schedulerEnv(
  rows: FakePostRow[],
  overrides: Partial<Env> = {},
): Promise<{ env: Env; db: ReturnType<typeof createPostDB> }> {
  const ciphertext = await encryptToken(ENCRYPTION_KEY, 'access-token-123');
  const db = createPostDB(rows, {
    auth: JSON.stringify({
      access_token_ciphertext: ciphertext,
      person_urn: PERSON_URN,
      name: 'Owner',
      token_expires_at: '2027-01-01T00:00:00Z',
      connected_at: '2026-01-01T00:00:00Z',
    }),
  });
  return { env: makeEnv({ DB: db, ...overrides }), db };
}

/** Attach a connected LinkedIn token to an existing fake DB. */
async function attachAuth(db: ReturnType<typeof createPostDB>): Promise<void> {
  const ciphertext = await encryptToken(ENCRYPTION_KEY, 'access-token-123');
  db.settings.set(
    'auth',
    JSON.stringify({
      access_token_ciphertext: ciphertext,
      person_urn: PERSON_URN,
      name: 'Owner',
      token_expires_at: '2027-01-01T00:00:00Z',
      connected_at: '2026-01-01T00:00:00Z',
    }),
  );
}

async function apiCall(
  env: Env,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
  return app.fetch(
    new Request(`https://worker.test${path}`, {
      method: init.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
    env,
    executionCtx,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  calls = [];
});

// ---------------------------------------------------------------------------
// 1. Claim before publishing
// ---------------------------------------------------------------------------

describe('claim before publishing', () => {
  it('two interleaved scheduler runs produce exactly one share call', async () => {
    const { env, db } = await schedulerEnv([postRow()]);

    let shareCount = 0;
    let releaseShare!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseShare = resolve;
    });
    let shareStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      shareStarted = resolve;
    });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v2/ugcPosts')) {
        shareCount++;
        shareStarted();
        if (shareCount === 1) await gate;
        return shareResponse();
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    // Run A claims the row and is held mid-share; run B overlaps it.
    const runA = runScheduler(env, NOW);
    await started;
    const runB = await runScheduler(env, NOW);
    releaseShare();
    const resultA = await runA;

    expect(shareCount).toBe(1);
    expect(resultA.posted).toBe(1);
    expect(runB.posted).toBe(0);
    expect(db.posts.get('post-1')!['status']).toBe('POSTED');
  });

  it('does not steal a fresh POSTING claim owned by another run', async () => {
    const { env } = await schedulerEnv([
      postRow({
        status: 'POSTING',
        updated_at: new Date(NOW.getTime() - 60_000).toISOString(),
      }),
    ]);
    stubFetch();

    const result = await runScheduler(env, NOW);

    expect(result.posted).toBe(0);
    expect(shareCalls()).toHaveLength(0);
  });

  it('reclaims a POSTING row abandoned by a crashed run older than the stale window', async () => {
    const { env, db } = await schedulerEnv([
      postRow({
        status: 'POSTING',
        updated_at: new Date(NOW.getTime() - CLAIM_STALE_MS - 60_000).toISOString(),
      }),
    ]);
    stubFetch();

    const result = await runScheduler(env, NOW);

    expect(result.posted).toBe(1);
    expect(shareCalls()).toHaveLength(1);
    expect(db.posts.get('post-1')!['status']).toBe('POSTED');
  });
});

// ---------------------------------------------------------------------------
// 2. scheduled_at is normalized to UTC ISO at write time
// ---------------------------------------------------------------------------

describe('normalizeScheduledAt', () => {
  it('converts offsets, whole-minute Z strings and zone-less values to UTC ISO', () => {
    expect(normalizeScheduledAt('2026-12-01T00:00:00-05:00')).toBe('2026-12-01T05:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01T09:00:00+05:00')).toBe('2026-12-01T04:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01T09:00:00Z')).toBe('2026-12-01T09:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01T09:00')).toBe('2026-12-01T09:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01 09:00')).toBe('2026-12-01T09:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01')).toBe('2026-12-01T00:00:00.000Z');
  });

  it('rejects values that parse to NaN', () => {
    expect(normalizeScheduledAt('not-a-date')).toBeNull();
    expect(normalizeScheduledAt('')).toBeNull();
    expect(normalizeScheduledAt('   ')).toBeNull();
  });
});

describe('scheduled_at write paths store UTC ISO', () => {
  it('normalizes on POST /api/posts (offsets and whole-minute Z)', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    const res = await apiCall(env, '/api/posts', {
      method: 'POST',
      body: {
        posts: [
          { markdown: '# A', scheduled_at: '2026-12-01T00:00:00-05:00' },
          { markdown: '# B', scheduled_at: '2026-12-01T09:00:00+05:00' },
          { markdown: '# C', scheduled_at: '2026-12-01T09:00:00Z' },
        ],
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { posts: { scheduled_at: string }[] };
    expect(body.posts.map((p) => p.scheduled_at)).toEqual([
      '2026-12-01T05:00:00.000Z',
      '2026-12-01T04:00:00.000Z',
      '2026-12-01T09:00:00.000Z',
    ]);
  });

  it('normalizes frontmatter import on POST /api/posts/upload', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    const res = await apiCall(env, '/api/posts/upload', {
      method: 'POST',
      body: {
        content: '---\nscheduled_at: 2026-12-01T09:00:00+05:00\n---\n# Hi',
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { posts: { scheduled_at: string }[] };
    expect(body.posts[0]!.scheduled_at).toBe('2026-12-01T04:00:00.000Z');
  });

  it('normalizes on PATCH /api/posts/:id and rejects an unparseable value', async () => {
    const db = createPostDB([postRow({ id: 'post-1' })]);
    const env = makeEnv({ DB: db });

    const bad = await apiCall(env, '/api/posts/post-1', {
      method: 'PATCH',
      body: { scheduled_at: 'definitely-not-a-date' },
    });
    expect(bad.status).toBe(400);
    const badBody = (await bad.json()) as { error: string };
    expect(badBody.error).toContain('Invalid scheduled_at date');

    const ok = await apiCall(env, '/api/posts/post-1', {
      method: 'PATCH',
      body: { scheduled_at: '2026-12-02T09:00:00-05:00' },
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { post: { scheduled_at: string } };
    expect(body.post.scheduled_at).toBe('2026-12-02T14:00:00.000Z');
  });

  it('rejects an unparseable scheduled_at on create', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    const res = await apiCall(env, '/api/posts', {
      method: 'POST',
      body: { posts: [{ markdown: '# A', scheduled_at: 'not-a-date' }] },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { errors: { error: string }[] };
    expect(body.errors[0]!.error).toContain('Invalid scheduled_at date');
  });

  // The three proven manifestations from the bug-hunt report's table.
  it('an offset that used to publish 4h early is not due before its UTC instant', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    await attachAuth(db);
    await apiCall(env, '/api/posts', {
      method: 'POST',
      body: { posts: [{ markdown: '# A', scheduled_at: '2026-12-01T00:00:00-05:00' }] },
    });
    stubFetch();

    // True instant is 05:00Z; the old raw string compared <= 01:00:00.000Z.
    const result = await runScheduler(env, new Date('2026-12-01T01:00:00.000Z'));

    expect(result).toMatchObject({ posted: 0, failed: 0, authNeeded: 0 });
    expect(shareCalls()).toHaveLength(0);
    expect([...db.posts.values()][0]!['status']).toBe('PENDING');
  });

  it('an offset that used to publish 5h late is due at its UTC instant', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    await attachAuth(db);
    await apiCall(env, '/api/posts', {
      method: 'POST',
      body: { posts: [{ markdown: '# A', scheduled_at: '2026-12-01T09:00:00+05:00' }] },
    });
    stubFetch();

    // True instant is 04:00Z; the old raw string only became due at 09:00Z.
    const result = await runScheduler(env, new Date('2026-12-01T04:00:00.000Z'));

    expect(result).toMatchObject({ posted: 1, failed: 0, authNeeded: 0 });
    expect(shareCalls()).toHaveLength(1);
  });

  it('a whole-minute ...Z timestamp is due on its own cron tick', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    await attachAuth(db);
    await apiCall(env, '/api/posts', {
      method: 'POST',
      body: { posts: [{ markdown: '# A', scheduled_at: '2026-12-01T09:00:00Z' }] },
    });
    stubFetch();

    // The old stored '09:00:00Z' sorted AFTER the '09:00:00.000Z' cutoff and
    // missed this tick, publishing ~15 minutes late.
    const result = await runScheduler(env, new Date('2026-12-01T09:00:00.000Z'));

    expect(result.posted).toBe(1);
    expect(shareCalls()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 3. Transient errors stay retryable; AUTH_NEEDED re-enqueues on reconnect
// ---------------------------------------------------------------------------

describe('transient errors stay retryable', () => {
  it('a 429 leaves the post PENDING with an attempt counter and backoff, then retries', async () => {
    const { env, db } = await schedulerEnv([postRow()]);
    let shareResponseStatus = 429;
    stubFetch({
      onShare: () =>
        shareResponseStatus === 429
          ? new Response('rate limited', { status: 429 })
          : shareResponse(),
    });

    const first = await runScheduler(env, NOW);
    expect(first).toMatchObject({ posted: 0, failed: 0, retried: 1 });
    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('PENDING');
    expect(row['publish_attempts']).toBe(1);
    expect(row['next_attempt_at']).toBe(
      new Date(NOW.getTime() + RETRY_BASE_DELAY_MS).toISOString(),
    );
    expect(String(row['error_log'])).toContain('429');

    // Before the backoff elapses nothing is attempted.
    const tooEarly = await runScheduler(env, new Date(NOW.getTime() + RETRY_BASE_DELAY_MS - 60_000));
    expect(tooEarly.posted).toBe(0);
    expect(shareCalls()).toHaveLength(1);

    // Once the backoff has elapsed the same post is picked up and published.
    shareResponseStatus = 201;
    const retried = await runScheduler(env, new Date(NOW.getTime() + RETRY_BASE_DELAY_MS));
    expect(retried.posted).toBe(1);
    expect(shareCalls()).toHaveLength(2);
    expect(db.posts.get('post-1')!['status']).toBe('POSTED');
  });

  it('a 5xx is retryable, not a permanent FAILED', async () => {
    const { env, db } = await schedulerEnv([postRow()]);
    stubFetch({ onShare: () => new Response('boom', { status: 503 }) });

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 0, failed: 0, retried: 1 });
    expect(db.posts.get('post-1')!['status']).toBe('PENDING');
    expect(db.posts.get('post-1')!['publish_attempts']).toBe(1);
  });

  it('a network error (no HTTP status) is retryable', async () => {
    const { env, db } = await schedulerEnv([postRow()]);
    stubFetch({
      onShare: () => {
        throw new TypeError('network connection lost');
      },
    });

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 0, failed: 0, retried: 1 });
    expect(db.posts.get('post-1')!['status']).toBe('PENDING');
    expect(String(db.posts.get('post-1')!['error_log'])).toContain('network connection lost');
  });

  it.each([400, 413, 422])('a permanent %i fails the post immediately', async (status) => {
    const { env, db } = await schedulerEnv([postRow()]);
    stubFetch({ onShare: () => new Response('rejected', { status }) });

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 0, failed: 1, retried: 0 });
    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('FAILED');
    expect(row['publish_attempts']).toBe(0);
    expect(String(row['error_log'])).toContain(`failed (${status})`);
  });

  it('gives up (FAILED) once the retry cap is reached so a broken post cannot loop forever', async () => {
    const { env, db } = await schedulerEnv([postRow()]);
    stubFetch({ onShare: () => new Response('still down', { status: 500 }) });

    let t = NOW;
    for (let i = 0; i < MAX_PUBLISH_ATTEMPTS; i++) {
      await runScheduler(env, t);
      t = new Date(t.getTime() + 2 * 60 * 60 * 1000); // past any backoff
    }

    expect(shareCalls()).toHaveLength(MAX_PUBLISH_ATTEMPTS);
    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('FAILED');
    expect(String(row['error_log'])).toContain(`Gave up after ${MAX_PUBLISH_ATTEMPTS} attempts`);

    // A FAILED post is never attempted again.
    await runScheduler(env, t);
    expect(shareCalls()).toHaveLength(MAX_PUBLISH_ATTEMPTS);
  });
});

describe('AUTH_NEEDED re-enqueue on reconnect', () => {
  function idToken(claims: Record<string, unknown>): string {
    const encode = (v: unknown) =>
      Buffer.from(JSON.stringify(v)).toString('base64url');
    return `${encode({ alg: 'none' })}.${encode(claims)}.sig`;
  }

  it('the OAuth callback puts AUTH_NEEDED posts back in the queue', async () => {
    const ciphertext = await encryptToken(ENCRYPTION_KEY, 'expired-token');
    const db = createPostDB(
      [
        postRow({ id: 'auth-1', status: 'AUTH_NEEDED', error_log: 'LinkedIn token expired or revoked' }),
        postRow({ id: 'posted-1', status: 'POSTED', linkedin_post_id: 'urn:li:share:1' }),
        postRow({ id: 'failed-1', status: 'FAILED', error_log: 'permanent' }),
      ],
      {
        auth: JSON.stringify({
          access_token_ciphertext: ciphertext,
          person_urn: PERSON_URN,
        }),
      },
    );
    const env = makeEnv({ DB: db });
    const state = await createOAuthState(env.AUTH_SECRET as string);

    stubFetch({
      onToken: () =>
        new Response(
          JSON.stringify({
            access_token: 'fresh-access-token',
            expires_in: 3600,
            id_token: idToken({ sub: 'abc123', name: 'Owner' }),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const res = await app.fetch(
      new Request(`https://worker.test/api/auth/callback?code=code-1&state=${encodeURIComponent(state)}`),
      env,
      executionCtx,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toContain('/auth/success');

    const requeued = db.posts.get('auth-1')!;
    expect(requeued['status']).toBe('PENDING');
    expect(requeued['error_log']).toBeNull();
    expect(requeued['next_attempt_at']).toBeNull();
    // Only AUTH_NEEDED rows are touched.
    expect(db.posts.get('posted-1')!['status']).toBe('POSTED');
    expect(db.posts.get('failed-1')!['status']).toBe('FAILED');
  });

  it('a post requeued by the callback is published by the next scheduler run', async () => {
    const { env, db } = await schedulerEnv([
      postRow({ status: 'AUTH_NEEDED', error_log: 'LinkedIn token expired or revoked' }),
    ]);
    const state = await createOAuthState(env.AUTH_SECRET as string);
    stubFetch({
      onToken: () =>
        new Response(
          JSON.stringify({
            access_token: 'fresh-access-token',
            expires_in: 3600,
            id_token: idToken({ sub: 'abc123', name: 'Owner' }),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const reconnect = await app.fetch(
      new Request(`https://worker.test/api/auth/callback?code=code-1&state=${encodeURIComponent(state)}`),
      env,
      executionCtx,
    );
    expect(reconnect.status).toBe(302);
    expect(db.posts.get('post-1')!['status']).toBe('PENDING');

    stubFetch(); // share succeeds
    const result = await runScheduler(env, NOW);

    expect(result.posted).toBe(1);
    expect(shareCalls()).toHaveLength(1);
    expect(db.posts.get('post-1')!['status']).toBe('POSTED');
  });
});

// ---------------------------------------------------------------------------
// Regression checks: daily cap + never-republish guard
// ---------------------------------------------------------------------------

describe('daily cap and never-republish guard are unchanged', () => {
  it('honours the daily cap: no publish once the cap is reached', async () => {
    const postedToday = Array.from({ length: 5 }, (_, i) =>
      postRow({
        id: `posted-${i}`,
        status: 'POSTED',
        posted_at: '2026-12-01T08:00:00.000Z',
        scheduled_at: '2026-12-01T08:00:00.000Z',
      }),
    );
    const { env, db } = await schedulerEnv([...postedToday, postRow({ id: 'due-1' })]);
    stubFetch();

    const result = await runScheduler(env, NOW);

    expect(result.posted).toBe(0);
    expect(result.skipped).toBe(1);
    expect(shareCalls()).toHaveLength(0);
    expect(db.posts.get('due-1')!['status']).toBe('PENDING');
  });

  it('never picks a POSTED post for publishing, even if its scheduled_at is in the past', async () => {
    const { env } = await schedulerEnv([
      postRow({ status: 'POSTED', posted_at: '2026-12-01T09:00:00.000Z' }),
    ]);
    stubFetch();

    const result = await runScheduler(env, NOW);

    expect(result.posted).toBe(0);
    expect(shareCalls()).toHaveLength(0);
  });

  it('refuses to edit or delete a POSTED post (409)', async () => {
    const db = createPostDB([postRow({ status: 'POSTED', posted_at: '2026-12-01T09:00:00Z' })]);
    const env = makeEnv({ DB: db });

    const edit = await apiCall(env, '/api/posts/post-1', {
      method: 'PATCH',
      body: { scheduled_at: '2026-12-02T09:00:00Z' },
    });
    expect(edit.status).toBe(409);

    const del = await apiCall(env, '/api/posts/post-1', { method: 'DELETE' });
    expect(del.status).toBe(409);
  });
});
