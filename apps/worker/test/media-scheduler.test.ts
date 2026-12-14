import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Post } from '@linkedin-poster/render';
import type { Env } from '../src/env';
import { runScheduler } from '../src/scheduler';
import { encryptToken } from '../src/crypto';

/**
 * Scheduler-level behaviour: text and link-card posts keep the single `ugcPosts`
 * call, image posts run the media pipeline, and a post is marked POSTED only
 * when the share call succeeds (a failed image step leaves it FAILED, never a
 * half-published POSTED row).
 */

const OWNER = 'urn:li:person:abc123';
const ENCRYPTION_KEY = 'test-encryption-key-0123456789abcdef';
const IMAGE_URL = 'https://cdn.example.com/launch.png';
const UPLOAD_URL = 'https://api.linkedin.com/mediaUpload/asset/feedshare-uploadedImage/0';
const ASSET_URN = 'urn:li:digitalmediaAsset:C5522AQGTYER3k3ByHQ';
const SHARE_URN = 'urn:li:share:7000000000000000001';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

interface PostRow extends Post {
  [key: string]: unknown;
}

/**
 * Tiny in-memory D1 covering exactly the statements `Repo`/`runScheduler` issue.
 * Keeps the tests free of workerd (see `test/helpers.ts` for the same idea).
 */
function createPostsDB(posts: PostRow[], authSetting: unknown) {
  const state = { posts, auth: authSetting };
  const ok = { success: true, meta: {}, results: [] as unknown[] };

  const db = {
    state,
    prepare(sql: string) {
      let bindings: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bindings = values;
          return statement;
        },
        async run() {
          if (/^UPDATE posts\s+SET status = 'POSTING'/iu.test(sql)) {
            const [nowISO, id, staleBefore] = bindings as [string, string, string];
            const row = state.posts.find((p) => p.id === id);
            const claimable =
              row !== undefined &&
              (row.status === 'PENDING' ||
                (row.status === 'POSTING' &&
                  String((row as Record<string, unknown>).updated_at ?? '') <= staleBefore));
            if (row && claimable) {
              row.status = 'POSTING';
              (row as Record<string, unknown>).updated_at = nowISO;
            }
            return { ...ok, meta: { changes: claimable ? 1 : 0 } };
          }
          if (/^UPDATE posts\s+SET status = 'PENDING', publish_attempts = \?/iu.test(sql)) {
            const [attempts, errorLog, nextAttemptAt, , id] = bindings as [
              number,
              string,
              string,
              string,
              string,
            ];
            const row = state.posts.find((p) => p.id === id);
            if (row) {
              row.status = 'PENDING';
              row.publish_attempts = attempts;
              row.error_log = errorLog;
              row.next_attempt_at = nextAttemptAt;
            }
            return { ...ok, meta: { changes: row ? 1 : 0 } };
          }
          if (/^UPDATE posts SET image_r2_key = \?/iu.test(sql)) {
            const [r2Key, , id] = bindings as [string, string, string];
            const row = state.posts.find((p) => p.id === id);
            if (row) row.image_r2_key = r2Key;
            return ok;
          }
          if (/^UPDATE posts SET linkedin_asset_urn/iu.test(sql)) {
            const [assetUrn, r2Key, , id] = bindings as [string, string, string, string];
            const row = state.posts.find((p) => p.id === id);
            if (row) {
              row.linkedin_asset_urn = assetUrn;
              row.image_r2_key = r2Key;
            }
            return ok;
          }
          if (/^UPDATE posts\s+SET status = 'POSTED'/iu.test(sql)) {
            const [linkedinPostId, urn, postedAt, , id] = bindings as [
              string,
              string,
              string,
              string,
              string,
            ];
            const row = state.posts.find((p) => p.id === id);
            if (row) {
              row.status = 'POSTED';
              row.linkedin_post_id = linkedinPostId;
              row.linkedin_post_urn = urn;
              row.posted_at = postedAt;
              row.error_log = null;
            }
            return ok;
          }
          if (/^UPDATE posts SET status = \?/iu.test(sql)) {
            const [status, errorLog, , id] = bindings as [Post['status'], string | null, string, string];
            const row = state.posts.find((p) => p.id === id);
            if (row) {
              row.status = status;
              row.error_log = errorLog;
            }
            return ok;
          }
          return ok;
        },
        async all() {
          if (/FROM posts\s+WHERE \(status = 'PENDING' OR \(status = 'POSTING' AND updated_at <= \?\)\)/iu.test(sql)) {
            const [staleBefore, nowISO] = bindings as [string, string];
            const due = state.posts.filter(
              (p) =>
                (p.status === 'PENDING' ||
                  (p.status === 'POSTING' &&
                    String((p as Record<string, unknown>).updated_at ?? '') <= staleBefore)) &&
                p.scheduled_at <= nowISO &&
                (p.next_attempt_at == null || p.next_attempt_at <= nowISO),
            );
            return { ...ok, results: due };
          }
          return ok;
        },
        async first() {
          if (/FROM settings WHERE key = \?/iu.test(sql)) {
            if (String(bindings[0]) !== 'auth') return null;
            return { value: JSON.stringify(state.auth) };
          }
          if (/\bCOUNT\(\*\)/u.test(sql)) {
            const day = String(bindings[0]);
            const count = state.posts.filter(
              (p) => p.status === 'POSTED' && p.posted_at?.slice(0, 10) === day,
            ).length;
            return { c: count };
          }
          return null;
        },
      };
      return statement;
    },
  };
  return db as unknown as D1Database & typeof db;
}

function createFakeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const bucket = {
    objects,
    async get(key: string) {
      const obj = objects.get(key);
      if (!obj) return null;
      return {
        key,
        size: obj.bytes.byteLength,
        httpMetadata: { contentType: obj.contentType },
        bytes: async () => obj.bytes,
      };
    },
    async put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, { bytes: value, contentType: options?.httpMetadata?.contentType });
      return { key };
    },
  };
  return bucket as unknown as R2Bucket & typeof bucket;
}

function makePost(overrides: Partial<PostRow> = {}): PostRow {
  return {
    id: 'post-1',
    markdown: 'Launch day',
    rendered_text: 'Launch day',
    char_count: 10,
    has_link_card: false,
    link_url: null,
    image_url: null,
    image_r2_key: null,
    linkedin_asset_urn: null,
    author_urn: OWNER,
    scheduled_at: '2026-12-01T09:00:00Z',
    status: 'PENDING',
    publish_attempts: 0,
    next_attempt_at: null,
    linkedin_post_id: null,
    linkedin_post_urn: null,
    error_log: null,
    posted_at: null,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

async function makeEnv(db: D1Database, bucket?: R2Bucket): Promise<Env> {
  return {
    DB: db,
    MEDIA: bucket,
    LINKEDIN_CLIENT_ID: 'id',
    LINKEDIN_CLIENT_SECRET: 'secret',
    LINKEDIN_REDIRECT_URI: 'https://worker.test/api/auth/callback',
    TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
    DEEPSEEK_API_KEY: '',
    APP_URL: 'https://linkedin-poster.pages.dev',
    DEFAULT_DAILY_CAP: '5',
    ENVIRONMENT: 'production',
  } as Env;
}

async function authSetting() {
  return {
    access_token_ciphertext: await encryptToken(ENCRYPTION_KEY, 'access-token'),
    person_urn: OWNER,
    name: 'Owner',
    token_expires_at: '2027-01-01T00:00:00Z',
    connected_at: '2026-01-01T00:00:00Z',
  };
}

const NOW = new Date('2026-12-01T10:00:00Z');

function stubFetch(handler: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; method: string; body: string | undefined }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = init?.body;
      calls.push({
        url,
        method: (init?.method ?? 'GET').toUpperCase(),
        body: typeof body === 'string' ? body : undefined,
      });
      return handler(url, init);
    }),
  );
  return calls;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

describe('runScheduler image path', () => {
  it('publishes an image post and records the asset URN', async () => {
    const post = makePost({ image_url: IMAGE_URL });
    const db = createPostsDB([post], await authSetting());
    const bucket = createFakeBucket();
    const calls = stubFetch((url) => {
      if (url === IMAGE_URL) return new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } });
      if (url.includes('/v2/assets')) {
        return json({
          value: {
            uploadMechanism: {
              'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest': { uploadUrl: UPLOAD_URL },
            },
            asset: ASSET_URN,
          },
        });
      }
      if (url === UPLOAD_URL) return new Response('', { status: 201 });
      return json({ id: SHARE_URN }, 201);
    });

    const result = await runScheduler(await makeEnv(db, bucket), NOW);

    expect(result).toEqual({ posted: 1, failed: 0, authNeeded: 0, skipped: 0, retried: 0, commentsPosted: 0, commentsFailed: 0 });
    expect(post.status).toBe('POSTED');
    expect(post.linkedin_asset_urn).toBe(ASSET_URN);
    expect(post.image_r2_key).toBe('posts/post-1/image');
    expect(post.linkedin_post_urn).toBe(SHARE_URN);
    expect(calls).toHaveLength(4); // download + register + upload + share
  });

  it('leaves a failed image post FAILED with the staged asset URN and no post id', async () => {
    const post = makePost({ image_url: IMAGE_URL });
    const db = createPostsDB([post], await authSetting());
    const bucket = createFakeBucket();
    stubFetch((url) => {
      if (url === IMAGE_URL) return new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } });
      if (url.includes('/v2/assets')) {
        return json({
          value: {
            uploadMechanism: {
              'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest': { uploadUrl: UPLOAD_URL },
            },
            asset: ASSET_URN,
          },
        });
      }
      return new Response('upload failed', { status: 422 });
    });

    const result = await runScheduler(await makeEnv(db, bucket), NOW);

    expect(result).toEqual({ posted: 0, failed: 1, authNeeded: 0, skipped: 0, retried: 0, commentsPosted: 0, commentsFailed: 0 });
    expect(post.status).toBe('FAILED');
    expect(post.error_log).toContain('LinkedIn image upload failed (422)');
    // Not published: no share id, no posted_at.
    expect(post.linkedin_post_id).toBeNull();
    expect(post.posted_at).toBeNull();
    // The stored binary and the registration are both recorded for debugging.
    expect(post.image_r2_key).toBe('posts/post-1/image');
    expect(post.linkedin_asset_urn).toBe(ASSET_URN);
  });

  it('marks AUTH_NEEDED when LinkedIn rejects the token during registration', async () => {
    const post = makePost({ image_url: IMAGE_URL });
    const db = createPostsDB([post], await authSetting());
    const bucket = createFakeBucket();
    stubFetch((url) => {
      if (url === IMAGE_URL) return new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } });
      return new Response('expired', { status: 401 });
    });

    const result = await runScheduler(await makeEnv(db, bucket), NOW);

    expect(result).toEqual({ posted: 0, failed: 0, authNeeded: 1, skipped: 0, retried: 0, commentsPosted: 0, commentsFailed: 0 });
    expect(post.status).toBe('AUTH_NEEDED');
    expect(post.linkedin_post_id).toBeNull();
    // The binary was stored before LinkedIn refused the token.
    expect(post.image_r2_key).toBe('posts/post-1/image');
    expect(post.linkedin_asset_urn).toBeNull();
  });

  it('fails an image post cleanly when the R2 binding is missing', async () => {
    const post = makePost({ image_url: IMAGE_URL });
    const db = createPostsDB([post], await authSetting());
    const calls = stubFetch(() => new Response('', { status: 200 }));

    const result = await runScheduler(await makeEnv(db, undefined), NOW);

    expect(result.failed).toBe(1);
    expect(post.status).toBe('FAILED');
    expect(post.error_log).toContain('R2 binding "MEDIA"');
    expect(calls).toHaveLength(0);
  });
});

describe('runScheduler unchanged paths', () => {
  it('posts a text-only post with a single ugcPosts call', async () => {
    const post = makePost();
    const db = createPostsDB([post], await authSetting());
    const calls = stubFetch(() => json({ id: SHARE_URN }, 201));

    const result = await runScheduler(await makeEnv(db, createFakeBucket()), NOW);

    expect(result.posted).toBe(1);
    expect(post.status).toBe('POSTED');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.linkedin.com/v2/ugcPosts');
    const content = (
      JSON.parse(calls[0]!.body!) as { specificContent: Record<string, Record<string, unknown>> }
    ).specificContent['com.linkedin.ugc.ShareContent']!;
    expect(content['shareMediaCategory']).toBe('NONE');
  });

  it('posts a link-card post with a single ugcPosts call and no media asset', async () => {
    const post = makePost({
      has_link_card: true,
      link_url: 'https://example.com/docs',
      rendered_text: 'Read https://example.com/docs',
    });
    const db = createPostsDB([post], await authSetting());
    const calls = stubFetch(() => json({ id: SHARE_URN }, 201));

    const result = await runScheduler(await makeEnv(db, createFakeBucket()), NOW);

    expect(result.posted).toBe(1);
    expect(calls).toHaveLength(1);
    const content = (
      JSON.parse(calls[0]!.body!) as { specificContent: Record<string, Record<string, unknown>> }
    ).specificContent['com.linkedin.ugc.ShareContent']!;
    expect(content['shareMediaCategory']).toBe('ARTICLE');
    expect(content['media']).toEqual([{ status: 'READY', originalUrl: 'https://example.com/docs' }]);
  });
});
