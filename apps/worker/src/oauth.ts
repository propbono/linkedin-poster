/**
 * LinkedIn OAuth 3-legged flow ("Share on LinkedIn" product, scope
 * `w_member_social`), plus OIDC `id_token` decoding for the member `sub`.
 */

export const LINKEDIN_SCOPE = 'openid profile email w_member_social';

const AUTHORIZE_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

export function buildAuthorizeUrl(
  clientId: string,
  redirectUri: string,
  state: string,
): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: LINKEDIN_SCOPE,
    state,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

export async function exchangeCode(opts: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: opts.code,
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      redirect_uri: opts.redirectUri,
    }).toString(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`LinkedIn token exchange failed (${res.status}): ${text}`);
  }
  return (await res.json()) as TokenResponse;
}

/**
 * Decode the `sub` and `name` claims from an OIDC id_token (JWT) without
 * verifying the signature — signature verification is unnecessary here because
 * the token comes directly from LinkedIn's token endpoint over HTTPS.
 */
export function decodeIdToken(idToken: string): { sub?: string; name?: string; email?: string } {
  const parts = idToken.split('.');
  if (parts.length < 2) return {};
  const payload = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
  const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4);
  try {
    const json = atob(padded);
    const decoded = JSON.parse(json) as Record<string, unknown>;
    return {
      sub: typeof decoded['sub'] === 'string' ? decoded['sub'] : undefined,
      name: typeof decoded['name'] === 'string' ? decoded['name'] : undefined,
      email: typeof decoded['email'] === 'string' ? decoded['email'] : undefined,
    };
  } catch {
    return {};
  }
}
