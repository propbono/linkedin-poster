import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Env } from '../../src/env';
import {
  publishImagePost,
  loadImageBinary,
  MediaError,
  MAX_IMAGE_BYTES,
  imageKey,
} from '../../src/media';
import { registerImageUpload, uploadImageBinary, createUgcPost } from '../../src/linkedin';

/**
 * The image-share path is three LinkedIn calls (register → binary upload → share)
 * on top of one download. These tests stub `fetch` and assert the exact order,
 * payloads and error surface without touching workerd.
 */

export const OWNER = 'urn:li:person:abc123';
export const TOKEN = 'test-access-token';
export const IMAGE_URL = 'https://cdn.example.com/launch.png';
export const UPLOAD_URL =
  'https://api.linkedin.com/mediaUpload/C5522AQGTYER3k3ByHQ/feedshare-uploadedImage/0?ca=vector_feedshare';
export const ASSET_URN = 'urn:li:digitalmediaAsset:C5522AQGTYER3k3ByHQ';
export const SHARE_URN = 'urn:li:share:7123456789012345678';

export const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A fake R2 bucket: in-memory objects with httpMetadata (what media.ts uses). */
export function createFakeBucket() {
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

export function envWith(bucket: R2Bucket | undefined): Pick<Env, 'MEDIA'> {
  return { MEDIA: bucket };
}

export interface CallLog {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

export type Handler = (call: CallLog) => Response | Promise<Response>;

/** Install a fetch stub that records every call and dispatches to `handler`. */
export function stubFetch(handler: Handler) {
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

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function registerResponse(): Response {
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

export function shareResponse(): Response {
  return new Response(JSON.stringify({ id: SHARE_URN }), {
    status: 201,
    headers: { 'Content-Type': 'application/json', 'X-RestLi-Id': SHARE_URN },
  });
}

/** Default happy-path handler: download, register, upload, share. */
export function happyPath(call: CallLog): Response {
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
