/**
 * LinkedIn "Share on LinkedIn" posting client via `POST /v2/ugcPosts`.
 *
 * Product: Share on LinkedIn, scope `w_member_social`, header
 * `X-Restli-Protocol-Version: 2.0.0`. The author is the member's Person URN,
 * derived from the OIDC `sub` claim (`urn:li:person:{sub}`).
 */

const UGC_POSTS_URL = 'https://api.linkedin.com/v2/ugcPosts';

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
