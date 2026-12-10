import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import type { Env } from '../src/env';
import { createSessionToken } from '../src/auth';
import { resetLoginThrottle } from '../src/loginThrottle';
import { makeEnv } from './helpers';

/**
 * HTTP-level image rules: a post may carry at most one image, the image URL must
 * be absolute http(s), and the parse preview surfaces what will attach so the
 * composer can show it (nothing silently dropped).
 */

const executionCtx = {} as ExecutionContext;

function call(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  return app.fetch(new Request(`https://worker.test${path}`, init), env, executionCtx);
}

function json(payload: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

async function authed(env: Env, path: string, payload: unknown): Promise<Response> {
  const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
  return call(env, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

/** Captures the `INSERT INTO posts` bindings so tests can assert the stored image_url. */
function capturePostsDB() {
  const inserted: { sql: string; bindings: unknown[] }[] = [];
  const db = {
    inserted,
    prepare(sql: string) {
      let bindings: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bindings = values;
          return statement;
        },
        async run() {
          if (/INSERT INTO posts/iu.test(sql)) inserted.push({ sql, bindings });
          return { success: true, meta: {}, results: [] };
        },
        async all() {
          return { success: true, meta: {}, results: [] };
        },
        async first() {
          return null;
        },
      };
      return statement;
    },
  };
  return db as unknown as D1Database & { inserted: typeof inserted };
}

beforeEach(() => {
  resetLoginThrottle();
});

describe('POST /api/posts image validation', () => {
  it('rejects a post with two image references instead of dropping one', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts', {
      markdown: 'Both ![a](https://cdn.example.com/1.png) and ![b](https://cdn.example.com/2.png)',
      scheduled_at: '2026-12-01T10:00:00Z',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { posts: unknown[]; errors: { error: string }[] };
    expect(body.posts).toHaveLength(0);
    expect(body.errors[0]!.error).toContain('A post can attach one image');
    expect(body.errors[0]!.error).toContain('https://cdn.example.com/1.png');
  });

  it('rejects a non-http image URL', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts', {
      markdown: 'Relative ![a](./assets/x.png)',
      scheduled_at: '2026-12-01T10:00:00Z',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { errors: { error: string }[] };
    expect(body.errors[0]!.error).toContain('Image URL must be an absolute http(s) URL');
  });

  it('accepts a single image reference', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts', {
      markdown: 'Launch ![shot](https://cdn.example.com/ok.png)',
      scheduled_at: '2026-12-01T10:00:00Z',
    });
    expect(res.status).toBe(200);
  });

  it('accepts an image-only post (empty commentary) but still rejects a truly empty post', async () => {
    const env = makeEnv();
    const imageOnly = await authed(env, '/api/posts', {
      markdown: '![shot](https://cdn.example.com/only.png)',
      scheduled_at: '2026-12-01T10:00:00Z',
    });
    expect(imageOnly.status).toBe(200);

    const empty = await authed(env, '/api/posts', {
      markdown: '   ',
      scheduled_at: '2026-12-01T10:00:00Z',
    });
    expect(empty.status).toBe(400);
    const body = (await empty.json()) as { errors: { error: string }[] };
    expect(body.errors[0]!.error).toBe('Post is empty');
  });
});

describe('POST /api/posts/parse image preview', () => {
  it('returns the attachment so the preview can show it', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts/parse', {
      content: [
        '---',
        'scheduled_at: 2026-12-01T09:00:00Z',
        '---',
        'Launch day',
        '',
        '![shot](https://cdn.example.com/ok.png)',
      ].join('\n'),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      posts: {
        rendered_text: string;
        images: { url: string }[];
        image_url: string | null;
        image_error: string | null;
      }[];
    };
    expect(body.posts).toHaveLength(1);
    expect(body.posts[0]!.rendered_text).toBe('Launch day');
    expect(body.posts[0]!.images).toEqual([{ url: 'https://cdn.example.com/ok.png' }]);
    expect(body.posts[0]!.image_url).toBe('https://cdn.example.com/ok.png');
    expect(body.posts[0]!.image_error).toBeNull();
  });

  it('reports a frontmatter image and flags too many images', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts/parse', {
      content: [
        '---',
        'image: https://cdn.example.com/fm.png',
        '---',
        'Body with ![x](https://cdn.example.com/body.png)',
      ].join('\n'),
    });
    const body = (await res.json()) as {
      posts: { image_url: string | null; image_error: string | null }[];
    };
    expect(body.posts[0]!.image_url).toBe('https://cdn.example.com/fm.png');
    expect(body.posts[0]!.image_error).toContain('A post can attach one image');
  });
});

describe('POST /api/posts explicit image_url', () => {
  it('creates a post whose image_url is set from an explicit image_url with no body image', async () => {
    const db = capturePostsDB();
    const env = makeEnv({ DB: db });
    const res = await authed(env, '/api/posts', {
      posts: [
        {
          markdown: 'Just text',
          scheduled_at: '2026-12-01T10:00:00Z',
          image_url: 'https://cdn.example.com/fm.png',
        },
      ],
    });
    expect(res.status).toBe(200);
    const insert = db.inserted.find((r) => /INSERT INTO posts/iu.test(r.sql));
    expect(insert).toBeDefined();
    // bind order: id, markdown, rendered_text, char_count, has_link_card, link_url, image_url, author_urn, scheduled_at, created_at, updated_at
    expect(insert!.bindings[6]).toBe('https://cdn.example.com/fm.png');
  });

  it('rejects a body image reference plus an explicit image_url as ambiguous', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts', {
      posts: [
        {
          markdown: 'Body ![x](https://cdn.example.com/body.png)',
          scheduled_at: '2026-12-01T10:00:00Z',
          image_url: 'https://cdn.example.com/fm.png',
        },
      ],
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { posts: unknown[]; errors: { error: string }[] };
    expect(body.posts).toHaveLength(0);
    expect(body.errors[0]!.error).toContain('A post can attach one image');
  });
});
