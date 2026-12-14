import { beforeEach, describe, expect, it } from 'vitest';
import type { Post } from '@linkedin-poster/render';
import { app } from '../src/index';
import type { Env } from '../src/env';
import { createSessionToken } from '../src/auth';
import { resetLoginThrottle } from '../src/loginThrottle';
import { makeEnv } from './helpers';
import {
  call,
  json,
} from './support/mediaHttp';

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
