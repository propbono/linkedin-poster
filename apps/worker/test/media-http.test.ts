import { beforeEach, describe, expect, it } from 'vitest';
import type { Post } from '@linkedin-poster/render';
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

    const frontmatterOnly = await authed(env, '/api/posts', {
      markdown: '',
      image_url: 'https://cdn.example.com/fm.png',
      scheduled_at: '2026-12-01T10:00:00Z',
    });
    expect(frontmatterOnly.status).toBe(200);

    const empty = await authed(env, '/api/posts', {
      markdown: '   ',
      scheduled_at: '2026-12-01T10:00:00Z',
    });
    expect(empty.status).toBe(400);
    const body = (await empty.json()) as { errors: { error: string }[] };
    expect(body.errors[0]!.error).toBe('Post is empty');
  });

  it('accepts a frontmatter-image-only upload with empty commentary', async () => {
    const db = capturePostsDB();
    const env = makeEnv({ DB: db });
    const res = await authed(env, '/api/posts/upload', {
      content: [
        '---',
        'scheduled_at: 2026-12-01T09:00:00Z',
        'image: https://cdn.example.com/fm.png',
        '---',
      ].join('\n'),
    });
    expect(res.status).toBe(200);
    const insert = db.inserted.find((r) => /INSERT INTO posts/iu.test(r.sql));
    expect(insert).toBeDefined();
    expect(insert!.bindings[6]).toBe('https://cdn.example.com/fm.png');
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
        frontmatter_image: string | null;
        image_error: string | null;
      }[];
    };
    expect(body.posts).toHaveLength(1);
    expect(body.posts[0]!.rendered_text).toBe('Launch day');
    expect(body.posts[0]!.images).toEqual([{ url: 'https://cdn.example.com/ok.png' }]);
    expect(body.posts[0]!.image_url).toBe('https://cdn.example.com/ok.png');
    expect(body.posts[0]!.frontmatter_image).toBeNull();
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
      posts: { image_url: string | null; frontmatter_image: string | null; image_error: string | null }[];
    };
    expect(body.posts[0]!.image_url).toBe('https://cdn.example.com/fm.png');
    expect(body.posts[0]!.frontmatter_image).toBe('https://cdn.example.com/fm.png');
    expect(body.posts[0]!.image_error).toContain('A post can attach one image');
  });

  it('surfaces a frontmatter-only image as the raw frontmatter_image', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts/parse', {
      content: [
        '---',
        'image: https://cdn.example.com/fm.png',
        '---',
        'Body without an image reference',
      ].join('\n'),
    });
    const body = (await res.json()) as {
      posts: { image_url: string | null; frontmatter_image: string | null; image_error: string | null }[];
    };
    expect(body.posts[0]!.image_url).toBe('https://cdn.example.com/fm.png');
    expect(body.posts[0]!.frontmatter_image).toBe('https://cdn.example.com/fm.png');
    expect(body.posts[0]!.image_error).toBeNull();
  });

  it('drops the link card in the preview when a frontmatter image accompanies a body URL', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts/parse', {
      content: [
        '---',
        'image: https://cdn.example.com/fm.png',
        '---',
        'See https://example.com/post',
      ].join('\n'),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      posts: {
        image_url: string | null;
        has_link_card: boolean;
        link_url: string | null;
        dropped_link_url: string | null;
      }[];
    };
    expect(body.posts[0]!.image_url).toBe('https://cdn.example.com/fm.png');
    expect(body.posts[0]!.has_link_card).toBe(false);
    expect(body.posts[0]!.link_url).toBeNull();
    expect(body.posts[0]!.dropped_link_url).toBe('https://example.com/post');
  });

  it('keeps the link card when the draft has one URL and no image', async () => {
    const env = makeEnv();
    const res = await authed(env, '/api/posts/parse', { content: 'See https://example.com/post' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      posts: {
        image_url: string | null;
        has_link_card: boolean;
        link_url: string | null;
        dropped_link_url: string | null;
      }[];
    };
    expect(body.posts[0]!.image_url).toBeNull();
    expect(body.posts[0]!.has_link_card).toBe(true);
    expect(body.posts[0]!.link_url).toBe('https://example.com/post');
    expect(body.posts[0]!.dropped_link_url).toBeNull();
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

  it('dedupes a body image reference and an identical explicit image_url', async () => {
    const db = capturePostsDB();
    const env = makeEnv({ DB: db });
    const res = await authed(env, '/api/posts', {
      posts: [
        {
          markdown: 'Body ![x](https://cdn.example.com/body.png)',
          scheduled_at: '2026-12-01T10:00:00Z',
          image_url: 'https://cdn.example.com/body.png',
        },
      ],
    });
    expect(res.status).toBe(200);
    const insert = db.inserted.find((r) => /INSERT INTO posts/iu.test(r.sql));
    expect(insert).toBeDefined();
    expect(insert!.bindings[6]).toBe('https://cdn.example.com/body.png');
  });

  it('drops the link card when a body URL is accompanied by an explicit image_url', async () => {
    const db = capturePostsDB();
    const env = makeEnv({ DB: db });
    const res = await authed(env, '/api/posts', {
      posts: [
        {
          markdown: 'See https://example.com/post',
          scheduled_at: '2026-12-01T10:00:00Z',
          image_url: 'https://cdn.example.com/x.png',
        },
      ],
    });
    expect(res.status).toBe(200);
    const insert = db.inserted.find((r) => /INSERT INTO posts/iu.test(r.sql));
    expect(insert).toBeDefined();
    expect(insert!.bindings[4]).toBe(0);
    expect(insert!.bindings[5]).toBeNull();
    expect(insert!.bindings[6]).toBe('https://cdn.example.com/x.png');
  });
});

describe('POST /api/posts/upload link-card suppression', () => {
  it('persists the image and drops the link card for a frontmatter image plus a body URL', async () => {
    const db = capturePostsDB();
    const env = makeEnv({ DB: db });
    const res = await authed(env, '/api/posts/upload', {
      content: [
        '---',
        'scheduled_at: 2026-12-01T09:00:00Z',
        'image: https://cdn.example.com/fm.png',
        '---',
        'See https://example.com/post',
      ].join('\n'),
    });
    expect(res.status).toBe(200);
    const insert = db.inserted.find((r) => /INSERT INTO posts/iu.test(r.sql));
    expect(insert).toBeDefined();
    expect(insert!.bindings[4]).toBe(0);
    expect(insert!.bindings[5]).toBeNull();
    expect(insert!.bindings[6]).toBe('https://cdn.example.com/fm.png');
  });
});

describe('PATCH /api/posts/:id image preservation', () => {
  function patchPostRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'post-patch',
      markdown: 'Just text',
      rendered_text: 'Just text',
      char_count: 9,
      has_link_card: 0,
      link_url: null,
      image_url: null,
      image_r2_key: null,
      linkedin_asset_urn: null,
      author_urn: 'urn:li:person:abc123',
      scheduled_at: '2026-12-01T10:00:00Z',
      status: 'PENDING',
      linkedin_post_id: null,
      linkedin_post_urn: null,
      error_log: null,
      posted_at: null,
      created_at: '2026-11-01T00:00:00.000Z',
      updated_at: '2026-11-01T00:00:00.000Z',
      ...overrides,
    };
  }

  function createPatchDB(initial: Record<string, unknown>) {
    const row = { ...initial };
    const ok = { success: true, meta: {}, results: [] as unknown[] };
    const db = {
      prepare(sql: string) {
        let bindings: unknown[] = [];
        const statement = {
          bind(...values: unknown[]) {
            bindings = values;
            return statement;
          },
          async run() {
            if (/^UPDATE posts\s+SET/iu.test(sql)) {
              const fields = [
                'markdown',
                'rendered_text',
                'char_count',
                'has_link_card',
                'link_url',
                'image_url',
                'image_r2_key',
                'linkedin_asset_urn',
                'scheduled_at',
                'author_urn',
                'updated_at',
              ];
              fields.forEach((f, i) => {
                row[f] = bindings[i];
              });
              row['id'] = bindings[bindings.length - 1];
            }
            return ok;
          },
          async first() {
            if (/FROM posts WHERE id = \?/iu.test(sql)) return row;
            return null;
          },
          async all() {
            return ok;
          },
        };
        return statement;
      },
    };
    return db as unknown as D1Database;
  }

  async function patchAuthed(env: Env, id: string, payload: unknown): Promise<Response> {
    const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
    return call(env, `/api/posts/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  }

  it('preserves the image on a schedule-only edit', async () => {
    const env = makeEnv({
      DB: createPatchDB(
        patchPostRow({
          image_url: 'https://cdn.example.com/fm.png',
          image_r2_key: 'posts/post-patch/image',
          linkedin_asset_urn: 'urn:li:digitalmediaAsset:C123',
        }),
      ),
    });
    const res = await patchAuthed(env, 'post-patch', { scheduled_at: '2026-12-02T10:00:00Z' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { post: Post };
    expect(body.post.image_url).toBe('https://cdn.example.com/fm.png');
    expect(body.post.image_r2_key).toBe('posts/post-patch/image');
    expect(body.post.linkedin_asset_urn).toBe('urn:li:digitalmediaAsset:C123');
  });

  it('replaces the image when the body introduces a new one', async () => {
    const env = makeEnv({
      DB: createPatchDB(patchPostRow({ image_url: 'https://cdn.example.com/old.png' })),
    });
    const res = await patchAuthed(env, 'post-patch', {
      markdown: 'Now ![x](https://cdn.example.com/new.png)',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { post: Post };
    expect(body.post.image_url).toBe('https://cdn.example.com/new.png');
  });

  it('lets an explicit image_url win when the body has none', async () => {
    const env = makeEnv({ DB: createPatchDB(patchPostRow({ image_url: null })) });
    const res = await patchAuthed(env, 'post-patch', {
      markdown: 'Still text',
      image_url: 'https://cdn.example.com/explicit.png',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { post: Post };
    expect(body.post.image_url).toBe('https://cdn.example.com/explicit.png');
  });

  it('accepts an empty markdown with an explicit image_url as an image-only edit', async () => {
    const env = makeEnv({
      DB: createPatchDB(
        patchPostRow({
          markdown: '',
          rendered_text: '',
          char_count: 0,
          image_url: 'https://cdn.example.com/old.png',
        }),
      ),
    });
    const res = await patchAuthed(env, 'post-patch', {
      markdown: '',
      image_url: 'https://cdn.example.com/new.png',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { post: Post };
    expect(body.post.image_url).toBe('https://cdn.example.com/new.png');
  });

  it('clears the image with an explicit null', async () => {
    const env = makeEnv({
      DB: createPatchDB(
        patchPostRow({
          image_url: 'https://cdn.example.com/old.png',
          image_r2_key: 'posts/post-patch/image',
          linkedin_asset_urn: 'urn:li:digitalmediaAsset:C123',
        }),
      ),
    });
    const res = await patchAuthed(env, 'post-patch', { image_url: null });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { post: Post };
    expect(body.post.image_url).toBeNull();
    expect(body.post.image_r2_key).toBeNull();
    expect(body.post.linkedin_asset_urn).toBeNull();
  });

  it('rejects a body image plus a differing explicit image_url', async () => {
    const env = makeEnv({ DB: createPatchDB(patchPostRow()) });
    const res = await patchAuthed(env, 'post-patch', {
      markdown: 'Body ![x](https://cdn.example.com/body.png)',
      image_url: 'https://cdn.example.com/explicit.png',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('A post can attach one image');
  });

  it('suppresses the link card when only image_url is set on a link-card post', async () => {
    const env = makeEnv({
      DB: createPatchDB(
        patchPostRow({
          markdown: 'See https://example.com/post',
          rendered_text: 'See https://example.com/post',
          char_count: 25,
          has_link_card: 1,
          link_url: 'https://example.com/post',
          image_url: null,
        }),
      ),
    });
    const res = await patchAuthed(env, 'post-patch', { image_url: 'https://cdn.example.com/x.png' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { post: Post };
    expect(body.post.image_url).toBe('https://cdn.example.com/x.png');
    expect(body.post.has_link_card).toBe(false);
    expect(body.post.link_url).toBeNull();
  });

  it('restores the link card when the image is cleared from a post whose body has one URL', async () => {
    const env = makeEnv({
      DB: createPatchDB(
        patchPostRow({
          markdown: 'See https://example.com/post',
          rendered_text: 'See https://example.com/post',
          char_count: 25,
          has_link_card: 0,
          link_url: null,
          image_url: 'https://cdn.example.com/old.png',
        }),
      ),
    });
    const res = await patchAuthed(env, 'post-patch', { image_url: null });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { post: Post };
    expect(body.post.image_url).toBeNull();
    expect(body.post.has_link_card).toBe(true);
    expect(body.post.link_url).toBe('https://example.com/post');
  });

  it('keeps media exclusive of the link card when markdown has a URL and image_url is explicit', async () => {
    const env = makeEnv({ DB: createPatchDB(patchPostRow()) });
    const res = await patchAuthed(env, 'post-patch', {
      markdown: 'See https://example.com/post',
      image_url: 'https://cdn.example.com/x.png',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { post: Post };
    expect(body.post.image_url).toBe('https://cdn.example.com/x.png');
    expect(body.post.has_link_card).toBe(false);
    expect(body.post.link_url).toBeNull();
  });
});
