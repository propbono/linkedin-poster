/**
 * LinkedIn "Share on LinkedIn" posting client via `POST /v2/ugcPosts`, plus the
 * optional first comment via `POST /v2/socialActions/{postUrn}/comments`.
 *
 * Product: Share on LinkedIn, scope `w_member_social`, header
 * `X-Restli-Protocol-Version: 2.0.0`. The author is the member's Person URN,
 * derived from the OIDC `sub` claim (`urn:li:person:{sub}`).
 *
 * Text and link-card posts are a single call. An image post is three calls, in
 * this order (verified against the Share on LinkedIn guide,
 * learn.microsoft.com/linkedin/consumer/integrations/self-serve/share-on-linkedin):
 *
 *   1. `POST /v2/assets?action=registerUpload` with
 *      `registerUploadRequest.recipes = ["urn:li:digitalmediaRecipe:feedshare-image"]`,
 *      `owner` = the member Person URN, and the fixed `serviceRelationships`
 *      (`OWNER` / `urn:li:userGeneratedContent`). The response carries
 *      `value.uploadMechanism["com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"].uploadUrl`
 *      and `value.asset` (a `urn:li:digitalmediaAsset:…` URN).
 *   2. Upload the raw binary to `uploadUrl` with the same bearer token. The docs
 *      prose says POST while their own sample uses `curl --upload-file`, which
 *      is a PUT — LinkedIn accepts the PUT, and that is what we send.
 *   3. `POST /v2/ugcPosts` with `shareMediaCategory: "IMAGE"` and
 *      `media: [{ status: "READY", media: <asset URN> }]`. `shareContent` holds
 *      either a link card or media, never both, so an image post drops the link.
 *
 * The `feedshare-image` path has no reliable alt-text field, so none is claimed
 * anywhere in this client.
 *
 * Note on the comments endpoint: current LinkedIn docs (Marketing API,
 * `socialActions/comments`) document the versioned
 * `POST https://api.linkedin.com/rest/socialActions/{shareUrn|ugcPostUrn}/comments`
 * with a `Linkedin-Version` header, and the newer `w_member_social_feed`
 * permission. This app posts through the legacy unversioned `/v2` family (same
 * as `/v2/ugcPosts`), which takes the URN percent-encoded in the path and the
 * `w_member_social` scope the existing OAuth flow already requests. If LinkedIn
 * retires `/v2` comments, switch `SOCIAL_ACTIONS_URL` and add a
 * `Linkedin-Version` header — nothing above this client changes.
 */

const API_BASE = 'https://api.linkedin.com';
const UGC_POSTS_URL = `${API_BASE}/v2/ugcPosts`;
const SOCIAL_ACTIONS_URL = 'https://api.linkedin.com/v2/socialActions';
const REGISTER_UPLOAD_URL = `${API_BASE}/v2/assets?action=registerUpload`;

/** Recipe for a member-share image on the ugcPosts path. */
export const FEEDSHARE_IMAGE_RECIPE = 'urn:li:digitalmediaRecipe:feedshare-image';

/** Key of the upload mechanism object in the `registerUpload` response. */
const MEDIA_UPLOAD_MECHANISM = 'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest';

/** Attach the HTTP status to thrown errors so the scheduler can classify the failure (auth vs transient vs permanent). */
function httpError(message: string, status: number): Error {
  const err = new Error(message);
  (err as Error & { status: number }).status = status;
  return err;
}

/** Error from the comments call, with the HTTP status when there was one. */
export interface LinkedInStatusError extends Error {
  status?: number;
}

function statusError(message: string, status?: number): LinkedInStatusError {
  const err = new Error(message) as LinkedInStatusError;
  if (status !== undefined) err.status = status;
  return err;
}

export interface UgcPostResult {
  /** Raw `id` field from the response body (a share URN). */
  id: string;
  /** The share URN (`urn:li:share:…`), used to build the LinkedIn permalink. */
  urn: string;
}

/**
 * Build the `ugcPosts` body.
 *
 * `assetUrn` (step 1's asset) wins over `linkUrl`: LinkedIn rejects a
 * `shareContent` that carries both, so the link card is dropped when media is
 * present (the renderer already reports that as `dropped_link_url`).
 */
export function buildUgcPayload(
  authorUrn: string,
  text: string,
  linkUrl: string | null,
  assetUrn: string | null = null,
) {
  const shareContent: Record<string, unknown> = {
    shareCommentary: { text },
    shareMediaCategory: assetUrn ? 'IMAGE' : linkUrl ? 'ARTICLE' : 'NONE',
  };
  if (assetUrn) {
    shareContent['media'] = [{ status: 'READY', media: assetUrn }];
  } else if (linkUrl) {
    shareContent['media'] = [{ status: 'READY', originalUrl: linkUrl }];
  }
  return {
    author: authorUrn,
    lifecycleState: 'PUBLISHED',
    specificContent: {
      'com.linkedin.ugc.ShareContent': shareContent,
    },
    visibility: {
      'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
    },
  };
}

export function linkedinPostUrl(urn: string): string {
  return `https://www.linkedin.com/feed/update/${urn}`;
}

/** Shape of the `registerUpload` response we depend on. */
export interface RegisterUploadResponse {
  value?: {
    uploadMechanism?: Record<string, { uploadUrl?: string } | undefined>;
    asset?: string;
  };
}

export interface RegisteredImageUpload {
  /** Short-lived pre-signed upload target for the binary. */
  uploadUrl: string;
  /** `urn:li:digitalmediaAsset:…` to put in `shareContent.media[0].media`. */
  assetUrn: string;
}

/**
 * Step 1: register an image upload and return the upload URL plus asset URN.
 * Throws (with `status`) when LinkedIn refuses the registration.
 */
export async function registerImageUpload(
  accessToken: string,
  ownerUrn: string,
): Promise<RegisteredImageUpload> {
  const res = await fetch(REGISTER_UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      registerUploadRequest: {
        recipes: [FEEDSHARE_IMAGE_RECIPE],
        owner: ownerUrn,
        serviceRelationships: [
          { relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' },
        ],
      },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    if (res.status === 401 || res.status === 403) {
      throw httpError(`LinkedIn auth error (${res.status})`, res.status);
    }
    throw httpError(`LinkedIn image registration failed (${res.status}): ${body}`, res.status);
  }

  const body = (await res.json().catch(() => ({}))) as RegisterUploadResponse;
  const uploadUrl = body.value?.uploadMechanism?.[MEDIA_UPLOAD_MECHANISM]?.uploadUrl;
  const assetUrn = body.value?.asset;
  if (!uploadUrl || !assetUrn) {
    throw httpError(
      'LinkedIn image registration returned no uploadUrl/asset URN',
      502,
    );
  }
  return { uploadUrl, assetUrn };
}

/**
 * Step 2: PUT the raw image bytes to the registered upload URL. The upload URL
 * is already signed, so only the bearer token travels with it.
 */
export async function uploadImageBinary(
  uploadUrl: string,
  accessToken: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<void> {
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': contentType,
    },
    body: bytes,
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw httpError(`LinkedIn auth error (${res.status})`, res.status);
    }
    throw httpError(`LinkedIn image upload failed (${res.status}): ${body}`, res.status);
  }
}

/**
 * Comment URL for a published post. LinkedIn takes the share/ugcPost URN in the
 * path, percent-encoded (`urn%3Ali%3Ashare%3A…`) so the `:`/`(`/`)` characters
 * survive routing.
 */
export function buildCommentUrl(postUrn: string): string {
  return `${SOCIAL_ACTIONS_URL}/${encodeURIComponent(postUrn)}/comments`;
}

/**
 * `POST /v2/socialActions/{postUrn}/comments` body. `actor` is the member
 * Person URN; `object` names the share the comment belongs to (required by the
 * docs even though it is also in the URL).
 */
export function buildCommentPayload(authorUrn: string, postUrn: string, text: string) {
  return {
    actor: authorUrn,
    object: postUrn,
    message: { text },
  };
}

/**
 * Publish one comment under an already-published post.
 *
 * Never called before the share is durably recorded as POSTED; the caller keeps
 * its own try/catch so a failure here cannot affect the post's publish state.
 */
export async function createComment(
  accessToken: string,
  authorUrn: string,
  postUrn: string,
  text: string,
): Promise<{ id: string }> {
  if (!postUrn) throw statusError('Cannot comment: the post URN is unknown');

  const res = await fetch(buildCommentUrl(postUrn), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(buildCommentPayload(authorUrn, postUrn, text)),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw statusError(`LinkedIn comment failed (${res.status}): ${body}`, res.status);
  }

  // The created comment's id comes back in the `x-restli-id` header; the body
  // may also carry it (and a comment URN). The header is authoritative.
  const headerId = res.headers.get('x-restli-id') ?? '';
  let bodyId = '';
  try {
    const parsed = (await res.json()) as { id?: string } | null;
    bodyId = parsed?.id ?? '';
  } catch {
    // Empty or non-JSON body: the header already has the id.
  }
  return { id: headerId || bodyId };
}

/** Step 3: create the share (text only, link card, or one image). */
export async function createUgcPost(
  accessToken: string,
  authorUrn: string,
  text: string,
  linkUrl: string | null,
  assetUrn: string | null = null,
): Promise<UgcPostResult> {
  const res = await fetch(UGC_POSTS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(buildUgcPayload(authorUrn, text, linkUrl, assetUrn)),
  });

  if (!res.ok) {
    const body = await res.text();
    if (res.status === 401 || res.status === 403) {
      throw httpError(`LinkedIn auth error (${res.status})`, res.status);
    }
    throw httpError(`LinkedIn ugcPosts failed (${res.status}): ${body}`, res.status);
  }

  const body = (await res.json()) as { id?: string };
  const headerId = res.headers.get('X-RestLi-Id');
  const urn = headerId || body.id || '';
  return { id: body.id ?? urn, urn };
}
