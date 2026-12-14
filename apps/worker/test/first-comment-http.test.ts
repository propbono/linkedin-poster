import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '@linkedin-poster/render';
import type { Env } from '../src/env';
import { app } from '../src/index';
import { encryptToken } from '../src/crypto';
import { runScheduler } from '../src/scheduler';
import { buildCommentPayload, buildCommentUrl, createComment } from '../src/linkedin';
import { createSessionToken } from '../src/auth';
import { createPostDB, makeEnv, type FakePostRow } from './helpers';
import {
  executionCtx,
} from './support/firstComment';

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
