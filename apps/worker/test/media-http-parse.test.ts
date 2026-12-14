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
} from './support/mediaHttp';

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
