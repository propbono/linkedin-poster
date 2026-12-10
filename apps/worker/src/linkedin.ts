/**
 * LinkedIn "Share on LinkedIn" posting client via `POST /v2/ugcPosts`, plus the
 * optional first comment via `POST /v2/socialActions/{postUrn}/comments`.
 *
 * Product: Share on LinkedIn, scope `w_member_social`, header
 * `X-Restli-Protocol-Version: 2.0.0`. The author is the member's Person URN,
 * derived from the OIDC `sub` claim (`urn:li:person:{sub}`).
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

const UGC_POSTS_URL = 'https://api.linkedin.com/v2/ugcPosts';
const SOCIAL_ACTIONS_URL = 'https://api.linkedin.com/v2/socialActions';

export interface UgcPostResult {
  /** Raw `id` field from the response body (a share URN). */
  id: string;
  /** The share URN (`urn:li:share:…`), used to build the LinkedIn permalink. */
  urn: string;
}

export function buildUgcPayload(authorUrn: string, text: string, linkUrl: string | null) {
  const shareContent: Record<string, unknown> = {
    shareCommentary: { text },
    shareMediaCategory: linkUrl ? 'ARTICLE' : 'NONE',
  };
  if (linkUrl) {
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

/** Error from the comments call, with the HTTP status when there was one. */
export interface LinkedInStatusError extends Error {
  status?: number;
}

function statusError(message: string, status?: number): LinkedInStatusError {
  const err = new Error(message) as LinkedInStatusError;
  if (status !== undefined) err.status = status;
  return err;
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

export async function createUgcPost(
  accessToken: string,
  authorUrn: string,
  text: string,
  linkUrl: string | null,
): Promise<UgcPostResult> {
  const res = await fetch(UGC_POSTS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-Restli-Protocol-Version': '2.0.0',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(buildUgcPayload(authorUrn, text, linkUrl)),
  });

  if (!res.ok) {
    const body = await res.text();
    if (res.status === 401 || res.status === 403) {
      const err = new Error(`LinkedIn auth error (${res.status})`);
      (err as Error & { status: number }).status = res.status;
      throw err;
    }
    const err = new Error(`LinkedIn ugcPosts failed (${res.status}): ${body}`);
    (err as Error & { status: number }).status = res.status;
    throw err;
  }

  const body = (await res.json()) as { id?: string };
  const headerId = res.headers.get('X-RestLi-Id');
  const urn = headerId || body.id || '';
  return { id: body.id ?? urn, urn };
}
