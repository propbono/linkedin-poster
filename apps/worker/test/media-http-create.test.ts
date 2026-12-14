import { beforeEach, describe, expect, it } from 'vitest';
import type { Post } from '@linkedin-poster/render';
import { app } from '../src/index';
import type { Env } from '../src/env';
import { createSessionToken } from '../src/auth';
import { resetLoginThrottle } from '../src/loginThrottle';
import { makeEnv } from './helpers';
import {
  json,
  authed,
  capturePostsDB,
} from './support/mediaHttp';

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
