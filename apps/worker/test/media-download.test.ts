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
import {
  IMAGE_URL,
  PNG_BYTES,
  createFakeBucket,
  envWith,
  stubFetch,
} from './support/mediaFlow';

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
