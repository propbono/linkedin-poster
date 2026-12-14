import type { Env } from './env';
import { isTransientHttpStatus } from './errors';
import {
  createUgcPost,
  registerImageUpload,
  uploadImageBinary,
  type UgcPostResult,
} from './linkedin';

/**
 * Image-attachment pipeline for one post.
 *
 * The binary is downloaded once, stored in the `MEDIA` R2 bucket (never in D1),
 * and then pushed through LinkedIn's three-call image-share flow in
 * `linkedin.ts`. D1 only ever holds the source URL, the R2 key and the resulting
 * `urn:li:digitalmediaAsset:…` URN.
 *
 * Every failure is a `MediaError` whose message names the failing step and what
 * to do about it, so `posts.error_log` is actionable. Nothing is marked POSTED
 * unless the final `ugcPosts` call succeeds (`scheduler.ts`).
 */

/** Which stage of the media pipeline failed. */
export type MediaStep = 'fetch' | 'store' | 'register' | 'upload' | 'share';

export class MediaError extends Error {
  readonly step: MediaStep;
  /**
   * True when retrying later can plausibly succeed (network error, 429/5xx);
   * false for permanent failures (bad image, 4xx rejection, missing binding).
   * The scheduler uses this to choose PENDING+backoff vs FAILED.
   */
  readonly retryable: boolean;

  constructor(step: MediaStep, message: string, status?: number, retryable?: boolean) {
    super(message);
    this.name = 'MediaError';
    this.step = step;
    if (status !== undefined) (this as Error & { status?: number }).status = status;
    this.retryable =
      retryable ?? (status !== undefined ? isTransientHttpStatus(status) : true);
  }
}

/** Content types LinkedIn accepts on `feedshare-image` (JPG, PNG, GIF). */
const SUPPORTED_IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
};

/** Guard against pulling an unbounded file into the Worker's 128 MB heap. */
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

/** Hostnames that never denote a public internet host. */
const PRIVATE_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost',
  'metadata.google.internal',
]);

function parseIPv4(hostname: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return null;
  return octets;
}

function isPrivateIPv4(octets: number[]): boolean {
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;
  if (a === 0 || a === 10 || a === 127) return true; // this-host, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && (b === 168 || b === 0)) return true; // 192.168/16, 192.0.0/24 + 192.0.2/24
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true; // benchmarking + doc
  if (a === 203 && b === 0) return true; // doc 203.0.113/24
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/** True for loopback, private, link-local, ULA or otherwise non-public hosts. */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (PRIVATE_HOSTNAMES.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;

  const v4 = parseIPv4(host);
  if (v4) return isPrivateIPv4(v4);

  if (host.includes(':')) {
    // IPv6 literal (URL keeps the brackets; stripped above).
    if (host === '::' || host === '::1') return true;
    const mapped = /^::ffff:(.+)$/i.exec(host);
    if (mapped) {
      const mappedV4 = parseIPv4(mapped[1]!);
      return mappedV4 ? isPrivateIPv4(mappedV4) : true;
    }
    const first = host.split(':')[0] ?? '';
    if (/^fe[89ab][0-9a-f]?$/i.test(first)) return true; // link-local fe80::/10
    if (/^f[cd][0-9a-f]{0,2}$/i.test(first)) return true; // unique local fc00::/7
    if (/^ff[0-9a-f]{0,2}$/i.test(first)) return true; // multicast ff00::/8
  }
  return false;
}

/**
 * Defence in depth for the operator-supplied image URL: only absolute
 * http(s) URLs on public hosts may be fetched. Returns a human-readable reason
 * when the URL is rejected, or `null` when it is allowed.
 */
export function imageUrlRejection(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return `Image URL is not a valid absolute URL: ${raw}`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `Image URL must use http or https (got ${url.protocol}): ${raw}`;
  }
  if (isPrivateHost(url.hostname)) {
    return `Image URL points at a private, loopback or link-local address: ${raw}`;
  }
  return null;
}

/** R2 key for a post's stored binary (deterministic, so retries overwrite). */
export function imageKey(postId: string): string {
  return `posts/${postId}/image`;
}

export interface StoredImage {
  bytes: Uint8Array;
  contentType: string;
  r2Key: string;
}

function normalizeContentType(raw: string | undefined): string {
  return (raw ?? '').split(';')[0]!.trim().toLowerCase();
}

/**
 * True when the server did not tell us which image type the bytes are, either
 * by omitting `Content-Type` or by serving a generic binary type (common on
 * file/CDN endpoints). Only in that case do we sniff the bytes instead.
 */
function isGenericContentType(contentType: string): boolean {
  return contentType === '' || contentType === 'application/octet-stream';
}

/**
 * Identify the formats LinkedIn accepts from their magic bytes (PNG / JPEG /
 * GIF). Returns the normalized content type, or null for anything else.
 */
function sniffImageType(bytes: Uint8Array): string | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.byteLength >= 6) {
    const sig = String.fromCharCode(
      bytes[0]!,
      bytes[1]!,
      bytes[2]!,
      bytes[3]!,
      bytes[4]!,
      bytes[5]!,
    );
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'image/gif';
  }
  return null;
}

/**
 * Read a download into memory without ever buffering more than `maxBytes`:
 * reject a declared `Content-Length` before reading, then stream the body and
 * abort as soon as the accumulated size crosses the cap.
 */
async function readImageBytes(res: Response, imageUrl: string, maxBytes: number): Promise<Uint8Array> {
  const declared = res.headers.get('content-length');
  if (declared !== null) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) {
      throw new MediaError(
        'fetch',
        `Image ${imageUrl} is ${n} bytes; the limit is ${maxBytes} bytes. Resize it and retry.`,
        undefined,
        false,
      );
    }
  }

  const reader = res.body?.getReader();
  if (!reader) {
    return new Uint8Array(await res.arrayBuffer());
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new MediaError(
        'fetch',
        `Image ${imageUrl} is ${total} bytes; the limit is ${maxBytes} bytes. Resize it and retry.`,
        undefined,
        false,
      );
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Read the binary from R2 when it is already there, otherwise download it from
 * `imageUrl` and store it in R2. Returns the bytes plus the R2 key they live at.
 */
export async function loadImageBinary(
  env: Pick<Env, 'MEDIA'>,
  postId: string,
  imageUrl: string,
  existingKey?: string | null,
): Promise<StoredImage> {
  const bucket = env.MEDIA;
  if (!bucket) {
    throw new MediaError(
      'store',
      'R2 binding "MEDIA" is not configured on this Worker, so image posts cannot be stored. ' +
        'Add the r2_buckets binding in apps/worker/wrangler.toml and redeploy.',
      undefined,
      false,
    );
  }

  const r2Key = existingKey ?? imageKey(postId);

  if (existingKey) {
    // A stored binary means a previous attempt already downloaded it; reuse it so
    // a retry only redoes the LinkedIn steps.
    const cached = await bucket.get(r2Key);
    if (cached) {
      const contentType = normalizeContentType(cached.httpMetadata?.contentType);
      if (SUPPORTED_IMAGE_TYPES[contentType]) {
        return { bytes: await cached.bytes(), contentType, r2Key };
      }
      if (isGenericContentType(contentType)) {
        const bytes = await cached.bytes();
        const sniffed = sniffImageType(bytes);
        if (sniffed) return { bytes, contentType: sniffed, r2Key };
      }
    }
  }

  const rejection = imageUrlRejection(imageUrl);
  if (rejection) {
    throw new MediaError('fetch', rejection);
  }

  let res: Response;
  try {
    res = await fetch(imageUrl);
  } catch (err) {
    throw new MediaError('fetch', `Could not download image ${imageUrl}: ${(err as Error).message}`);
  }
  if (!res.ok) {
    throw new MediaError(
      'fetch',
      `Could not download image ${imageUrl} (HTTP ${res.status}). ` +
        'Use a public http(s) URL that returns the image directly.',
      res.status,
    );
  }

  const declaredType = normalizeContentType(res.headers.get('content-type') ?? undefined);
  const genericType = isGenericContentType(declaredType);
  if (!genericType && !SUPPORTED_IMAGE_TYPES[declaredType]) {
    throw new MediaError(
      'fetch',
      `Unsupported image type "${declaredType || 'unknown'}" for ${imageUrl}: LinkedIn accepts JPG, PNG and GIF.`,
    );
  }

  const bytes = await readImageBytes(res, imageUrl, MAX_IMAGE_BYTES);
  if (bytes.byteLength === 0) {
    throw new MediaError('fetch', `Image ${imageUrl} is empty (0 bytes).`, undefined, false);
  }

  // Missing or generic (`application/octet-stream`) Content-Type: the binary
  // can still be a valid image, so trust the magic bytes. A recognized but
  // unsupported declared type (e.g. image/webp) is rejected above.
  let contentType = declaredType;
  if (genericType) {
    const sniffed = sniffImageType(bytes);
    if (!sniffed) {
      throw new MediaError(
        'fetch',
        `Unsupported image type "${declaredType || 'unknown'}" for ${imageUrl}: LinkedIn accepts JPG, PNG and GIF.`,
      );
    }
    contentType = sniffed;
  }

  try {
    await bucket.put(r2Key, bytes, { httpMetadata: { contentType } });
  } catch (err) {
    throw new MediaError('store', `Could not store image in R2 (${r2Key}): ${(err as Error).message}`);
  }

  return { bytes, contentType, r2Key };
}

export interface PublishImageOptions {
  postId: string;
  accessToken: string;
  /** LinkedIn member Person URN; also the registered asset owner. */
  ownerUrn: string;
  /** Rendered `shareCommentary.text`. */
  text: string;
  /** Source image URL (already validated as a supported image at publish time). */
  imageUrl: string;
  /** R2 key from a previous attempt, if the binary is already stored. */
  r2Key?: string | null;
  /** Called as soon as the binary is in R2, before any LinkedIn call. */
  onStoredImage?: (r2Key: string) => Promise<void>;
  /** Called once step 1 (register) succeeds, so the asset URN can be persisted. */
  onAssetRegistered?: (assetUrn: string, r2Key: string) => Promise<void>;
}

export interface PublishImageResult extends UgcPostResult {
  /** `urn:li:digitalmediaAsset:…` referenced by `shareContent.media[0].media`. */
  assetUrn: string;
  /** Where the binary lives in R2. */
  r2Key: string;
}

/**
 * Publish an image post: store the binary in R2, register + upload it to
 * LinkedIn, then create the share with `shareMedia`. The link card is never
 * sent alongside media (LinkedIn rejects that combination).
 */
export async function publishImagePost(
  env: Pick<Env, 'MEDIA'>,
  opts: PublishImageOptions,
): Promise<PublishImageResult> {
  const stored = await loadImageBinary(env, opts.postId, opts.imageUrl, opts.r2Key);
  // Remember where the binary lives before touching LinkedIn, so a retry never
  // downloads it again even if registration fails.
  await opts.onStoredImage?.(stored.r2Key);

  let registration;
  try {
    registration = await registerImageUpload(opts.accessToken, opts.ownerUrn);
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    throw new MediaError('register', (err as Error).message, status);
  }

  await opts.onAssetRegistered?.(registration.assetUrn, stored.r2Key);

  try {
    await uploadImageBinary(registration.uploadUrl, opts.accessToken, stored.bytes, stored.contentType);
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    throw new MediaError('upload', (err as Error).message, status);
  }

  try {
    const share = await createUgcPost(opts.accessToken, opts.ownerUrn, opts.text, null, registration.assetUrn);
    return { ...share, assetUrn: registration.assetUrn, r2Key: stored.r2Key };
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    throw new MediaError('share', (err as Error).message, status);
  }
}
