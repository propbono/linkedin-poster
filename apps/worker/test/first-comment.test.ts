import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '@linkedin-poster/render';
import type { Env } from '../src/env';
import { app } from '../src/index';
import { encryptToken } from '../src/crypto';
import { runScheduler } from '../src/scheduler';
import { buildCommentPayload, buildCommentUrl, createComment } from '../src/linkedin';
import { createSessionToken } from '../src/auth';
import { createPostDB, makeEnv, type FakePostRow } from './helpers';

const executionCtx = {} as ExecutionContext;

const PERSON_URN = 'urn:li:person:abc123';
const SHARE_URN = 'urn:li:share:7000000000000000000';
const COMMENT_ID = '6643206422739898368';
const NOW = new Date('2026-12-01T10:00:00Z');

interface RecordedCall {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
}

let calls: RecordedCall[] = [];

function shareResponse(urn = SHARE_URN): Response {
  return new Response(JSON.stringify({ id: urn }), {
    status: 201,
    headers: { 'x-restli-id': urn },
  });
}

function commentResponse(id = COMMENT_ID): Response {
  return new Response(JSON.stringify({ id }), {
    status: 201,
    headers: { 'x-restli-id': id },
  });
}

/**
 * Stub the two LinkedIn calls the scheduler can make. Every call is recorded so
 * the tests can assert both the payload and that nothing extra fired (in
 * particular: never a second share).
 */
function stubLinkedIn(overrides: { post?: () => Response; comment?: () => Response } = {}) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    if (url.includes('/v2/ugcPosts')) return (overrides.post ?? (() => shareResponse()))();
    if (url.includes('/comments')) return (overrides.comment ?? (() => commentResponse()))();
    throw new Error(`unexpected fetch: ${url}`);
  });
}

const shareCalls = () => calls.filter((c) => c.url.includes('/v2/ugcPosts'));
const commentCalls = () => calls.filter((c) => c.url.includes('/comments'));

function postRow(overrides: Partial<FakePostRow> = {}): FakePostRow {
  return {
    id: 'post-1',
    markdown: '# Body',
    rendered_text: 'Body',
    char_count: 4,
    has_link_card: 0,
    link_url: null,
    author_urn: PERSON_URN,
    scheduled_at: '2026-12-01T09:00:00Z',
    status: 'PENDING',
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

/** A post queued with a first comment, using the renderer for both fields. */
function postWithComment(commentMarkdown: string, overrides: Partial<FakePostRow> = {}) {
  return postRow({
    first_comment: commentMarkdown,
    first_comment_text: renderMarkdown(commentMarkdown).text,
    ...overrides,
  });
}

async function schedulerEnv(rows: FakePostRow[]): Promise<{ env: Env; db: ReturnType<typeof createPostDB> }> {
  const env = makeEnv();
  const ciphertext = await encryptToken(env.TOKEN_ENCRYPTION_KEY, 'access-token-123');
  const db = createPostDB(rows, {
    auth: JSON.stringify({
      access_token_ciphertext: ciphertext,
      person_urn: PERSON_URN,
      token_expires_at: '2027-01-01T00:00:00Z',
    }),
  });
  return { env: makeEnv({ DB: db }), db };
}

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// LinkedIn client
// ---------------------------------------------------------------------------

describe('buildCommentUrl', () => {
  it('percent-encodes the post URN in the socialActions path', () => {
    expect(buildCommentUrl('urn:li:share:123')).toBe(
      'https://api.linkedin.com/v2/socialActions/urn%3Ali%3Ashare%3A123/comments',
    );
  });
});

describe('buildCommentPayload', () => {
  it('sends the member actor, the commented post and the text', () => {
    expect(buildCommentPayload(PERSON_URN, SHARE_URN, 'hello')).toEqual({
      actor: PERSON_URN,
      object: SHARE_URN,
      message: { text: 'hello' },
    });
  });
});

describe('createComment', () => {
  it('returns the id from the x-restli-id response header', async () => {
    stubLinkedIn({ comment: () => new Response('', { status: 201, headers: { 'x-restli-id': COMMENT_ID } }) });
    await expect(createComment('token', PERSON_URN, SHARE_URN, 'hi')).resolves.toEqual({ id: COMMENT_ID });
    expect(commentCalls()[0]!.headers['X-Restli-Protocol-Version']).toBe('2.0.0');
  });

  it('surfaces the HTTP status on failure', async () => {
    stubLinkedIn({ comment: () => new Response('{"message":"nope"}', { status: 500 }) });
    await expect(createComment('token', PERSON_URN, SHARE_URN, 'hi')).rejects.toMatchObject({
      status: 500,
    });
  });
});

// ---------------------------------------------------------------------------
// Scheduler: unchanged path
// ---------------------------------------------------------------------------

describe('scheduler without a first comment', () => {
  it('publishes exactly as before and never calls the comments endpoint', async () => {
    stubLinkedIn();
    const { env, db } = await schedulerEnv([postRow()]);

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({
      posted: 1,
      failed: 0,
      authNeeded: 0,
      skipped: 0,
      commentsPosted: 0,
      commentsFailed: 0,
    });
    expect(shareCalls()).toHaveLength(1);
    expect(commentCalls()).toHaveLength(0);

    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('POSTED');
    expect(row['linkedin_post_urn']).toBe(SHARE_URN);
    expect(row['first_comment_status']).toBeNull();
    expect(row['first_comment_error']).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Scheduler: first comment
// ---------------------------------------------------------------------------

describe('scheduler with a first comment', () => {
  it('posts the comment under the captured share URN with the rendered text', async () => {
    stubLinkedIn();
    const commentMarkdown = '# The link\n\nRead **[the post](https://example.com/a)**.';
    const { env, db } = await schedulerEnv([postWithComment(commentMarkdown)]);

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 1, commentsPosted: 1, commentsFailed: 0 });
    expect(shareCalls()).toHaveLength(1);
    expect(commentCalls()).toHaveLength(1);

    const [comment] = commentCalls();
    // The exact URN from the share response, percent-encoded in the path.
    expect(comment!.url).toBe(buildCommentUrl(SHARE_URN));
    expect(comment!.url).toContain('urn%3Ali%3Ashare%3A');
    expect(comment!.body).toEqual({
      actor: PERSON_URN,
      object: SHARE_URN,
      message: { text: renderMarkdown(commentMarkdown).text },
    });
    expect((comment!.body as { message: { text: string } }).message.text).toBe(
      // The renderer is lossy on purpose: link text is dropped, the URL stays.
      'The link\n\nRead https://example.com/a.',
    );

    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('POSTED');
    expect(row['linkedin_post_urn']).toBe(SHARE_URN);
    expect(row['first_comment_status']).toBe('POSTED');
    expect(row['first_comment_error']).toBeNull();
    expect(row['first_comment_id']).toBe(COMMENT_ID);
    expect(row['first_comment_posted_at']).toBe(NOW.toISOString());
  });

  it('publishes the comment for a link-in-comment post with no link card', async () => {
    stubLinkedIn();
    const commentMarkdown = 'Full details: https://example.com/launch';
    const { env } = await schedulerEnv([
      postWithComment(commentMarkdown, { rendered_text: 'Launch day', has_link_card: 0, link_url: null }),
    ]);

    await runScheduler(env, NOW);

    expect(shareCalls()).toHaveLength(1);
    expect(commentCalls()).toHaveLength(1);
    expect((commentCalls()[0]!.body as { message: { text: string } }).message.text).toBe(
      'Full details: https://example.com/launch',
    );
  });
});

// ---------------------------------------------------------------------------
// Failure isolation — the critical requirement
// ---------------------------------------------------------------------------

describe('comment failure after a successful publish', () => {
  it('keeps the post POSTED and records the comment error separately', async () => {
    stubLinkedIn({
      comment: () => new Response('{"message":"Comment create throttled"}', { status: 429 }),
    });
    const { env, db } = await schedulerEnv([postWithComment('https://example.com/a')]);

    const result = await runScheduler(env, NOW);

    expect(result.posted).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.authNeeded).toBe(0);
    expect(result.commentsPosted).toBe(0);
    expect(result.commentsFailed).toBe(1);

    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('POSTED');
    expect(row['posted_at']).toBe(NOW.toISOString());
    expect(row['error_log']).toBeNull();
    expect(row['first_comment_status']).toBe('FAILED');
    expect(row['first_comment_error']).toContain('LinkedIn comment failed (429)');
    expect(row['first_comment_id']).toBeNull();

    // Exactly one share for the whole run: the comment never republished it.
    expect(shareCalls()).toHaveLength(1);
  });

  it('treats a comment 401 as a comment error, not a post auth failure', async () => {
    stubLinkedIn({ comment: () => new Response('{"message":"revoked"}', { status: 401 }) });
    const { env, db } = await schedulerEnv([postWithComment('https://example.com/a')]);

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 1, failed: 0, authNeeded: 0, commentsFailed: 1 });
    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('POSTED');
    expect(row['first_comment_status']).toBe('FAILED');
  });

  it('never re-publishes on a later run after a failed comment', async () => {
    stubLinkedIn({ comment: () => new Response('boom', { status: 500 }) });
    const { env, db } = await schedulerEnv([postWithComment('https://example.com/a')]);

    await runScheduler(env, NOW);
    calls = [];
    const second = await runScheduler(env, new Date('2026-12-01T10:15:00Z'));

    expect(second).toMatchObject({ posted: 0, failed: 0, skipped: 0, commentsPosted: 0 });
    expect(calls).toHaveLength(0); // no due posts, so no LinkedIn call at all
    expect(db.posts.get('post-1')!['status']).toBe('POSTED');
  });

  it('keeps publishing the rest of the queue when one comment fails', async () => {
    stubLinkedIn({ comment: () => new Response('boom', { status: 500 }) });
    const { env, db } = await schedulerEnv([
      postWithComment('https://example.com/a', { id: 'post-1' }),
      postRow({ id: 'post-2', scheduled_at: '2026-12-01T09:30:00Z' }),
    ]);

    // The stub above always fails comments; the second post has none.
    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 2, commentsFailed: 1, failed: 0 });
    expect(db.posts.get('post-2')!['status']).toBe('POSTED');
  });
});

// ---------------------------------------------------------------------------
// Rendering parity (preview == payload)
// ---------------------------------------------------------------------------

describe('first-comment rendering', () => {
  const samples = [
    '# Heading',
    '**bold** and _italic_ and ~~strike~~',
    '- one\n- two',
    'Read [docs](https://example.com/docs) now #tag @Name',
    '> quoted line',
    '`inline code` and a bare https://example.com/bare',
  ];

  it.each(samples)('matches the body renderer for %j', async (commentMarkdown) => {
    stubLinkedIn();
    const { env } = await schedulerEnv([
      postWithComment(commentMarkdown, { markdown: commentMarkdown, rendered_text: renderMarkdown(commentMarkdown).text }),
    ]);

    await runScheduler(env, NOW);

    const body = (shareCalls()[0]!.body as { specificContent: Record<string, { shareCommentary: { text: string } }> })
      .specificContent['com.linkedin.ugc.ShareContent']!.shareCommentary.text;
    const comment = (commentCalls()[0]!.body as { message: { text: string } }).message.text;
    // Same renderer, so a comment and a post of the same Markdown are identical.
    expect(comment).toBe(renderMarkdown(commentMarkdown).text);
    expect(comment).toBe(body);
  });
});

// ---------------------------------------------------------------------------
// HTTP layer: storing the first comment
// ---------------------------------------------------------------------------

async function apiCall(
  env: Env,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
  return app.fetch(
    new Request(`https://worker.test${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    }),
    env,
    executionCtx,
  );
}

describe('POST /api/posts first_comment', () => {
  it('stores the raw Markdown and the rendered comment text', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    const comment = '# The link\n\nhttps://example.com/a';

    const res = await apiCall(env, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        posts: [{ markdown: '# Body', scheduled_at: '2026-12-01T09:00:00Z', first_comment: comment }],
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { posts: { first_comment: string; first_comment_text: string }[] };
    expect(body.posts).toHaveLength(1);
    expect(body.posts[0]!.first_comment).toBe(comment);
    expect(body.posts[0]!.first_comment_text).toBe(renderMarkdown(comment).text);
  });

  it('honours first_comment in the single-object shortcut form', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    const comment = '# The link\n\nhttps://example.com/a';

    const res = await apiCall(env, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        markdown: '# Body',
        scheduled_at: '2026-12-01T09:00:00Z',
        first_comment: comment,
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { posts: { first_comment: string; first_comment_text: string }[] };
    expect(body.posts).toHaveLength(1);
    expect(body.posts[0]!.first_comment).toBe(comment);
    expect(body.posts[0]!.first_comment_text).toBe(renderMarkdown(comment).text);
  });

  it('leaves both comment fields null when omitted', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });

    const res = await apiCall(env, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({ posts: [{ markdown: '# Body', scheduled_at: '2026-12-01T09:00:00Z' }] }),
    });

    const body = (await res.json()) as { posts: { first_comment: string | null; first_comment_text: string | null }[] };
    expect(body.posts[0]!.first_comment).toBeNull();
    expect(body.posts[0]!.first_comment_text).toBeNull();
  });

  it('rejects a comment over the LinkedIn comment limit', async () => {
    const env = makeEnv({ DB: createPostDB() });
    const res = await apiCall(env, '/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        posts: [
          { markdown: '# Body', scheduled_at: '2026-12-01T09:00:00Z', first_comment: 'x'.repeat(1251) },
        ],
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { errors: { error: string }[] };
    expect(body.errors[0]!.error).toContain('First comment is 1251 characters');
  });
});

describe('POST /api/posts/upload first_comment frontmatter', () => {
  it('parses first_comment from frontmatter into the stored post', async () => {
    const db = createPostDB();
    const env = makeEnv({ DB: db });
    const file = [
      '---',
      'scheduled_at: 2026-12-01T09:00:00Z',
      'first_comment: The link is **[here](https://example.com/a)**.',
      '---',
      '# Launch',
      '',
      'Body text.',
    ].join('\n');

    const parseRes = await apiCall(env, '/api/posts/parse', {
      method: 'POST',
      body: JSON.stringify({ content: file }),
    });
    const parsed = (await parseRes.json()) as {
      posts: { first_comment: string | null; first_comment_text: string | null }[];
    };
    expect(parsed.posts[0]!.first_comment).toBe('The link is **[here](https://example.com/a)**.');
    expect(parsed.posts[0]!.first_comment_text).toBe('The link is https://example.com/a.');

    const uploadRes = await apiCall(env, '/api/posts/upload', {
      method: 'POST',
      body: JSON.stringify({ content: file }),
    });
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as {
      posts: { id: string; first_comment_text: string | null }[];
    };
    expect(uploaded.posts[0]!.first_comment_text).toBe('The link is https://example.com/a.');
    // The fake INSERT only stores the columns the INSERT names; the comment
    // outcome columns stay unset (= NULL in D1) until the scheduler runs.
    expect(db.posts.get(uploaded.posts[0]!.id)!['first_comment_status']).toBeUndefined();
  });
});
