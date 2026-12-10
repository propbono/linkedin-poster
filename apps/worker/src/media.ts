import type { Env } from './env';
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

  constructor(step: MediaStep, message: string, status?: number) {
    super(message);
    this.name = 'MediaError';
    this.step = step;
    if (status !== undefined) (this as Error & { status?: number }).status = status;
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
    }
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
    );
  }

  const contentType = normalizeContentType(res.headers.get('content-type') ?? undefined);
  if (!SUPPORTED_IMAGE_TYPES[contentType]) {
    throw new MediaError(
      'fetch',
      `Unsupported image type "${contentType || 'unknown'}" for ${imageUrl}: LinkedIn accepts JPG, PNG and GIF.`,
    );
  }

  const bytes = await readImageBytes(res, imageUrl, MAX_IMAGE_BYTES);
  if (bytes.byteLength === 0) {
    throw new MediaError('fetch', `Image ${imageUrl} is empty (0 bytes).`);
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
