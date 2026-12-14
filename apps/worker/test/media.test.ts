import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Env } from '../src/env';
import {
  publishImagePost,
  loadImageBinary,
  MediaError,
  MAX_IMAGE_BYTES,
  imageKey,
} from '../src/media';
import { registerImageUpload, uploadImageBinary, createUgcPost } from '../src/linkedin';

/**
 * The image-share path is three LinkedIn calls (register → binary upload → share)
 * on top of one download. These tests stub `fetch` and assert the exact order,
 * payloads and error surface without touching workerd.
 */

const OWNER = 'urn:li:person:abc123';
const TOKEN = 'test-access-token';
const IMAGE_URL = 'https://cdn.example.com/launch.png';
const UPLOAD_URL =
  'https://api.linkedin.com/mediaUpload/C5522AQGTYER3k3ByHQ/feedshare-uploadedImage/0?ca=vector_feedshare';
const ASSET_URN = 'urn:li:digitalmediaAsset:C5522AQGTYER3k3ByHQ';
const SHARE_URN = 'urn:li:share:7123456789012345678';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A fake R2 bucket: in-memory objects with httpMetadata (what media.ts uses). */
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
        arrayBuffer: async () => obj.bytes.buffer,
      };
    },
    async put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, {
        bytes: value,
        contentType: options?.httpMetadata?.contentType,
      });
      return { key, size: value.byteLength };
    },
  };
  return bucket as unknown as R2Bucket & typeof bucket;
}

function envWith(bucket: R2Bucket | undefined): Pick<Env, 'MEDIA'> {
  return { MEDIA: bucket };
}

interface CallLog {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Handler = (call: CallLog) => Response | Promise<Response>;

/** Install a fetch stub that records every call and dispatches to `handler`. */
function stubFetch(handler: Handler) {
  const calls: CallLog[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    const rawHeaders = new Headers(init?.headers ?? {});
    rawHeaders.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const body = init?.body;
    const call: CallLog = {
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      headers,
      body: body === undefined ? undefined : typeof body === 'string' ? body : `<binary ${(body as Uint8Array).byteLength}>`,
    };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function registerResponse(): Response {
  return jsonResponse({
    value: {
      uploadMechanism: {
        'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest': {
          headers: {},
          uploadUrl: UPLOAD_URL,
        },
      },
      mediaArtifact: `urn:li:digitalmediaMediaArtifact:(${ASSET_URN},urn:li:digitalmediaMediaArtifactClass:feedshare-uploadedImage)`,
      asset: ASSET_URN,
    },
  });
}

function shareResponse(): Response {
  return new Response(JSON.stringify({ id: SHARE_URN }), {
    status: 201,
    headers: { 'Content-Type': 'application/json', 'X-RestLi-Id': SHARE_URN },
  });
}

/** Default happy-path handler: download, register, upload, share. */
function happyPath(call: CallLog): Response {
  if (call.url === IMAGE_URL) {
    return new Response(PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
  }
  if (call.url.includes('/v2/assets')) return registerResponse();
  if (call.url === UPLOAD_URL) return new Response('', { status: 201 });
  if (call.url.includes('/v2/ugcPosts')) return shareResponse();
  return new Response('unexpected ' + call.url, { status: 500 });
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('publishImagePost: the three-call LinkedIn image flow', () => {
  it('downloads, stores in R2, registers, uploads and shares in order', async () => {
    const bucket = createFakeBucket();
    const calls = stubFetch(happyPath);
    const registered: { assetUrn: string; r2Key: string }[] = [];

    const result = await publishImagePost(envWith(bucket), {
      postId: 'post-1',
      accessToken: TOKEN,
      ownerUrn: OWNER,
      text: 'Launch day',
      imageUrl: IMAGE_URL,
      onAssetRegistered: async (assetUrn, r2Key) => {
        registered.push({ assetUrn, r2Key });
      },
    });

    // 1 download + 3 LinkedIn calls, in this order.
    expect(calls.map((c) => `${c.method} ${c.url.split('?')[0]}`)).toEqual([
      `GET ${IMAGE_URL}`,
      'POST https://api.linkedin.com/v2/assets',
      `PUT ${UPLOAD_URL.split('?')[0]}`,
      'POST https://api.linkedin.com/v2/ugcPosts',
    ]);

    // Step 1: registerUpload request shape.
    const register = JSON.parse(calls[1]!.body!) as {
      registerUploadRequest: {
        recipes: string[];
        owner: string;
        serviceRelationships: { relationshipType: string; identifier: string }[];
      };
    };
    expect(register.registerUploadRequest.recipes).toEqual([
      'urn:li:digitalmediaRecipe:feedshare-image',
    ]);
    expect(register.registerUploadRequest.owner).toBe(OWNER);
    expect(register.registerUploadRequest.serviceRelationships).toEqual([
      { relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' },
    ]);
    expect(register.registerUploadRequest).not.toHaveProperty('recipe');
    expect(calls[1]!.headers['authorization']).toBe(`Bearer ${TOKEN}`);
    expect(calls[1]!.headers['x-restli-protocol-version']).toBe('2.0.0');

    // Step 2: raw binary PUT to the returned uploadUrl with the bearer token.
    expect(calls[2]!.body).toBe(`<binary ${PNG_BYTES.byteLength}>`);
    expect(calls[2]!.headers['authorization']).toBe(`Bearer ${TOKEN}`);
    expect(calls[2]!.headers['content-type']).toBe('image/png');

    // Step 3: shareMedia references the registered asset urn.
    const share = JSON.parse(calls[3]!.body!) as {
      author: string;
      specificContent: Record<string, Record<string, unknown>>;
    };
    const content = share.specificContent['com.linkedin.ugc.ShareContent']!;
    expect(share.author).toBe(OWNER);
    expect(content['shareCommentary']).toEqual({ text: 'Launch day' });
    expect(content['shareMediaCategory']).toBe('IMAGE');
    expect(content['media']).toEqual([{ status: 'READY', media: ASSET_URN }]);

    // R2 holds the binary; nothing binary went to D1 (db is not touched here).
    expect(bucket.objects.get(imageKey('post-1'))?.contentType).toBe('image/png');
    expect([...bucket.objects.keys()]).toEqual(['posts/post-1/image']);

    // Asset URN + R2 key are reported for persistence as soon as step 1 lands.
    expect(registered).toEqual([{ assetUrn: ASSET_URN, r2Key: 'posts/post-1/image' }]);

    expect(result).toEqual({
      id: SHARE_URN,
      urn: SHARE_URN,
      assetUrn: ASSET_URN,
      r2Key: 'posts/post-1/image',
    });
  });

  it('never sends a link card alongside media', async () => {
    const bucket = createFakeBucket();
    const calls = stubFetch(happyPath);

    await publishImagePost(envWith(bucket), {
      postId: 'post-2',
      accessToken: TOKEN,
      ownerUrn: OWNER,
      text: 'Text',
      imageUrl: IMAGE_URL,
      // A link URL is not even an input here; buildUgcPayload ignores it when an
      // asset URN is present. Assert the payload has no originalUrl.
    });

    const share = calls[3]!.body!;
    expect(share).not.toContain('originalUrl');
  });

  it('reuses the stored R2 binary instead of downloading again', async () => {
    const bucket = createFakeBucket();
    await bucket.put('posts/post-3/image', PNG_BYTES, { httpMetadata: { contentType: 'image/png' } });
    const calls = stubFetch(happyPath);

    const result = await publishImagePost(envWith(bucket), {
      postId: 'post-3',
      accessToken: TOKEN,
      ownerUrn: OWNER,
      text: 'Text',
      imageUrl: IMAGE_URL,
      r2Key: 'posts/post-3/image',
    });

    expect(calls.map((c) => c.url)).not.toContain(IMAGE_URL);
    expect(result.r2Key).toBe('posts/post-3/image');
    expect(calls).toHaveLength(3);
  });
});

describe('publishImagePost: failures leave no published post', () => {
  it('records the R2 key before registering and the asset URN after', async () => {
    const bucket = createFakeBucket();
    const order: string[] = [];
    stubFetch(happyPath);

    await publishImagePost(envWith(bucket), {
      postId: 'post-13',
      accessToken: TOKEN,
      ownerUrn: OWNER,
      text: 'Text',
      imageUrl: IMAGE_URL,
      onStoredImage: async (r2Key) => {
        order.push(`stored:${r2Key}`);
      },
      onAssetRegistered: async (assetUrn) => {
        order.push(`registered:${assetUrn}`);
      },
    });

    expect(order).toEqual(['stored:posts/post-13/image', `registered:${ASSET_URN}`]);
  });

  it('fails at step 1 (register) with an actionable error', async () => {
    const bucket = createFakeBucket();
    const calls = stubFetch((call) => {
      if (call.url === IMAGE_URL) {
        return new Response(PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      if (call.url.includes('/v2/assets')) {
        return new Response('{"message":"invalid recipe"}', { status: 400 });
      }
      return new Response('', { status: 500 });
    });
    const registered: string[] = [];

    const err = await publishImagePost(envWith(bucket), {
      postId: 'post-4',
      accessToken: TOKEN,
      ownerUrn: OWNER,
      text: 'Text',
      imageUrl: IMAGE_URL,
      onAssetRegistered: async (assetUrn) => {
        registered.push(assetUrn);
      },
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(MediaError);
    expect((err as MediaError).step).toBe('register');
    expect((err as MediaError).message).toContain('LinkedIn image registration failed (400)');
    expect((err as MediaError).message).toContain('invalid recipe');
    // No share call was attempted and nothing was recorded as registered.
    expect(calls.some((c) => c.url.includes('/v2/ugcPosts'))).toBe(false);
    expect(registered).toEqual([]);
    // The binary is still in R2 for the retry.
    expect(bucket.objects.has(imageKey('post-4'))).toBe(true);
  });

  it('fails at step 2 (binary upload) after the asset URN is recorded', async () => {
    const bucket = createFakeBucket();
    const calls = stubFetch((call) => {
      if (call.url === IMAGE_URL) {
        return new Response(PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      if (call.url.includes('/v2/assets')) return registerResponse();
      if (call.url === UPLOAD_URL) return new Response('upload rejected', { status: 413 });
      return shareResponse();
    });
    const registered: string[] = [];

    const err = await publishImagePost(envWith(bucket), {
      postId: 'post-5',
      accessToken: TOKEN,
      ownerUrn: OWNER,
      text: 'Text',
      imageUrl: IMAGE_URL,
      onAssetRegistered: async (assetUrn) => {
        registered.push(assetUrn);
      },
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(MediaError);
    expect((err as MediaError).step).toBe('upload');
    expect((err as MediaError).message).toContain('LinkedIn image upload failed (413)');
    expect(registered).toEqual([ASSET_URN]);
    expect(calls.some((c) => c.url.includes('/v2/ugcPosts'))).toBe(false);
  });

  it('fails at step 3 (share creation)', async () => {
    const bucket = createFakeBucket();
    const calls = stubFetch((call) => {
      if (call.url === IMAGE_URL) {
        return new Response(PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      if (call.url.includes('/v2/assets')) return registerResponse();
      if (call.url === UPLOAD_URL) return new Response('', { status: 201 });
      return new Response('{"message":"share rejected"}', { status: 422 });
    });

    const err = await publishImagePost(envWith(bucket), {
      postId: 'post-6',
      accessToken: TOKEN,
      ownerUrn: OWNER,
      text: 'Text',
      imageUrl: IMAGE_URL,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(MediaError);
    expect((err as MediaError).step).toBe('share');
    expect((err as MediaError).message).toContain('LinkedIn ugcPosts failed (422)');
    expect(calls.some((c) => c.url.includes('/v2/ugcPosts'))).toBe(true);
  });

  it('surfaces a 401 from step 1 as MediaError with status 401 (scheduler -> AUTH_NEEDED)', async () => {
    const bucket = createFakeBucket();
    stubFetch((call) => {
      if (call.url === IMAGE_URL) {
        return new Response(PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      return new Response('expired', { status: 401 });
    });

    const err = (await publishImagePost(envWith(bucket), {
      postId: 'post-7',
      accessToken: TOKEN,
      ownerUrn: OWNER,
      text: 'Text',
      imageUrl: IMAGE_URL,
    }).catch((e: unknown) => e)) as MediaError;

    expect(err.step).toBe('register');
    expect((err as MediaError & { status?: number }).status).toBe(401);
  });
});

describe('loadImageBinary', () => {
  it('stores the binary in R2 and returns its key', async () => {
    const bucket = createFakeBucket();
    stubFetch(() => new Response(PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png; charset=binary' } }));

    const stored = await loadImageBinary(envWith(bucket), 'post-8', IMAGE_URL);

    expect(stored.r2Key).toBe('posts/post-8/image');
    expect(stored.contentType).toBe('image/png');
    expect(stored.bytes.byteLength).toBe(PNG_BYTES.byteLength);
    expect(bucket.objects.get('posts/post-8/image')?.contentType).toBe('image/png');
  });

  it('fails closed with a clear error when the R2 binding is missing', async () => {
    const err = (await loadImageBinary(envWith(undefined), 'post-9', IMAGE_URL).catch(
      (e: unknown) => e,
    )) as MediaError;
    expect(err.step).toBe('store');
    expect(err.message).toContain('R2 binding "MEDIA"');
  });

  it('rejects an unsupported content type', async () => {
    const bucket = createFakeBucket();
    stubFetch(() => new Response(PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/webp' } }));
    const err = (await loadImageBinary(envWith(bucket), 'post-10', IMAGE_URL).catch(
      (e: unknown) => e,
    )) as MediaError;
    expect(err.step).toBe('fetch');
    expect(err.message).toContain('LinkedIn accepts JPG, PNG and GIF');
  });

  it('sniffs PNG magic bytes when Content-Type is missing', async () => {
    const bucket = createFakeBucket();
    stubFetch(() => new Response(PNG_BYTES, { status: 200 }));

    const stored = await loadImageBinary(envWith(bucket), 'post-sniff-png', IMAGE_URL);

    expect(stored.contentType).toBe('image/png');
    expect(stored.bytes.byteLength).toBe(PNG_BYTES.byteLength);
    expect(bucket.objects.get('posts/post-sniff-png/image')?.contentType).toBe('image/png');
  });

  it('sniffs JPEG magic bytes when Content-Type is application/octet-stream', async () => {
    const bucket = createFakeBucket();
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    stubFetch(
      () =>
        new Response(jpeg, {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
    );

    const stored = await loadImageBinary(envWith(bucket), 'post-sniff-jpeg', IMAGE_URL);

    expect(stored.contentType).toBe('image/jpeg');
  });

  it('sniffs GIF magic bytes when Content-Type is application/octet-stream', async () => {
    const bucket = createFakeBucket();
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]); // GIF89a…
    stubFetch(
      () =>
        new Response(gif, {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
    );

    const stored = await loadImageBinary(envWith(bucket), 'post-sniff-gif', IMAGE_URL);

    expect(stored.contentType).toBe('image/gif');
  });

  it('rejects application/octet-stream bytes that are not a supported image', async () => {
    const bucket = createFakeBucket();
    const notAnImage = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    stubFetch(
      () =>
        new Response(notAnImage, {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
    );

    const err = (await loadImageBinary(envWith(bucket), 'post-sniff-bad', IMAGE_URL).catch(
      (e: unknown) => e,
    )) as MediaError;

    expect(err.step).toBe('fetch');
    expect(err.message).toContain('LinkedIn accepts JPG, PNG and GIF');
    expect(bucket.objects.size).toBe(0);
  });

  it('reports a non-OK download', async () => {
    const bucket = createFakeBucket();
    stubFetch(() => new Response('nope', { status: 404 }));
    const err = (await loadImageBinary(envWith(bucket), 'post-11', IMAGE_URL).catch(
      (e: unknown) => e,
    )) as MediaError;
    expect(err.step).toBe('fetch');
    expect(err.message).toContain('HTTP 404');
  });

  it('rejects an oversized image before storing it', async () => {
    const bucket = createFakeBucket();
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    stubFetch(() => new Response(big, { status: 200, headers: { 'Content-Type': 'image/png' } }));
    const err = (await loadImageBinary(envWith(bucket), 'post-12', IMAGE_URL).catch(
      (e: unknown) => e,
    )) as MediaError;
    expect(err.step).toBe('fetch');
    expect(err.message).toContain('the limit is');
    expect(bucket.objects.size).toBe(0);
  });

  it('rejects early when Content-Length already exceeds the cap', async () => {
    const bucket = createFakeBucket();
    stubFetch(() =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Length': String(MAX_IMAGE_BYTES + 1) },
      }),
    );
    const err = (await loadImageBinary(envWith(bucket), 'post-cl', IMAGE_URL).catch(
      (e: unknown) => e,
    )) as MediaError;
    expect(err.step).toBe('fetch');
    expect(err.message).toContain('the limit is');
    expect(err.message).toContain(String(MAX_IMAGE_BYTES + 1));
    expect(bucket.objects.size).toBe(0);
  });

  it('streams and aborts once the accumulated size crosses the cap', async () => {
    const bucket = createFakeBucket();
    let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    stubFetch(() => new Response(body, { status: 200, headers: { 'Content-Type': 'image/png' } }));
    const err = (await loadImageBinary(envWith(bucket), 'post-stream', IMAGE_URL).catch(
      (e: unknown) => e,
    )) as MediaError;
    expect(err.step).toBe('fetch');
    expect(err.message).toContain('the limit is');
    expect(bucket.objects.size).toBe(0);
    expect(cancelled).toBe(true);
  });

  it('re-downloads when the persisted key is missing instead of serving a stale cached binary', async () => {
    const bucket = createFakeBucket();
    const imageA = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const imageB = new Uint8Array([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);

    await bucket.put(imageKey('post-stale'), imageA, { httpMetadata: { contentType: 'image/png' } });

    const calls = stubFetch((call) =>
      new Response(call.url.includes('b.png') ? imageB : imageA, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }),
    );

    const stored = await loadImageBinary(envWith(bucket), 'post-stale', 'https://cdn.example.com/b.png', null);

    expect(stored.bytes).toEqual(imageB);
    expect(stored.r2Key).toBe(imageKey('post-stale'));
    expect(bucket.objects.get(imageKey('post-stale'))?.bytes).toEqual(imageB);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://cdn.example.com/b.png');
  });
});

describe('linkedin client steps in isolation', () => {
  it('registerImageUpload requires the uploadUrl and asset in the response', async () => {
    stubFetch(() => jsonResponse({ value: { asset: ASSET_URN } }));
    await expect(registerImageUpload(TOKEN, OWNER)).rejects.toThrow(/no uploadUrl\/asset URN/);
  });

  it('uploadImageBinary sends a PUT with the token', async () => {
    const calls = stubFetch(() => new Response('', { status: 201 }));
    await uploadImageBinary(UPLOAD_URL, TOKEN, PNG_BYTES, 'image/png');
    expect(calls[0]!.method).toBe('PUT');
    expect(calls[0]!.headers['authorization']).toBe(`Bearer ${TOKEN}`);
  });

  it('createUgcPost sends one READY media entry per image', async () => {
    const calls = stubFetch(() => shareResponse());
    const result = await createUgcPost(TOKEN, OWNER, 'Text', null, ASSET_URN);
    const content = (
      JSON.parse(calls[0]!.body!) as { specificContent: Record<string, Record<string, unknown>> }
    ).specificContent['com.linkedin.ugc.ShareContent']!;
    expect(content['shareMediaCategory']).toBe('IMAGE');
    expect(content['media']).toEqual([{ status: 'READY', media: ASSET_URN }]);
    expect(result.urn).toBe(SHARE_URN);
  });
});
