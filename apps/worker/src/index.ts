import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import {
  LINKEDIN_MAX_CHARS,
  LINKEDIN_MAX_COMMENT_CHARS,
  normalizeScheduledAt,
  renderMarkdown,
  splitMarkdownFile,
  type AIAction,
  type AIRequest,
  type RenderResult,
  type UserSettings,
} from '@linkedin-poster/render';
import type { Env } from './env';
import { Repo, type CreatePostData } from './db';
import { encryptToken, isTokenEncryptionKeyValid } from './crypto';
import {
  buildAuthorizeUrl,
  exchangeCode,
  decodeIdToken,
  createOAuthState,
  verifyOAuthState,
  oauthStateSecret,
} from './oauth';
import { runScheduler, getAuthState } from './scheduler';
import { runAI, resolveProvider } from './ai';
import {
  createSessionToken,
  passwordMatches,
  resolveSessionTtlSeconds,
} from './auth';
import { checkLoginThrottle, clearFailedLogins, recordFailedLogin } from './loginThrottle';
import { authGate, isAuthConfigured, isDevBypass } from './gate';

const app = new Hono<{ Bindings: Env }>();

/**
 * Explicit CORS allowlist: the deployed Pages origin (`APP_URL`) plus the local
 * Vite dev servers. Arbitrary origins are never reflected.
 */
export function allowedOrigins(env: Pick<Env, 'APP_URL'>): string[] {
  const origins = new Set<string>(['http://localhost:5173', 'http://127.0.0.1:5173']);
  if (env.APP_URL) {
    try {
      origins.add(new URL(env.APP_URL).origin);
    } catch {
      // Ignore a malformed APP_URL rather than widening the allowlist.
    }
  }
  return [...origins];
}

app.use('*', async (c, next) => {
  const allowlist = allowedOrigins(c.env);
  return cors({
    origin: (origin) => (allowlist.includes(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  })(c, next);
});

// Auth gate for everything that is not explicitly public (see `gate.ts`).
app.use('*', authGate);

const AI_ACTIONS: AIAction[] = ['draft', 'rewrite', 'shorten', 'tone', 'hook'];

/**
 * Validate a `scheduled_at` input and normalize it to a UTC ISO string. The
 * normalized form is what must be stored: `getDuePosts` compares it as a string
 * against `now.toISOString()`, so offsets and missing milliseconds would
 * otherwise publish early, late, or a cron tick off.
 */
function validateScheduledAt(value: unknown): { iso: string } | { error: string } {
  if (typeof value !== 'string' || value.trim() === '') {
    return { error: 'scheduled_at must be an ISO string' };
  }
  const iso = normalizeScheduledAt(value);
  if (!iso) return { error: `Invalid scheduled_at date: ${value}` };
  return { iso };
}

interface RenderOutput {
  rendered_text: string;
  char_count: number;
  has_link_card: boolean;
  link_url: string | null;
  image_url: string | null;
  dropped_link_url: string | null;
}

/**
 * Resolve the one image a post attaches, from its Markdown references plus an
 * optional frontmatter `image:`.
 *
 * Exactly one is allowed: LinkedIn's `shareContent` carries a single image on
 * the `feedshare-image` path, and refusing a second reference is how nothing gets
 * silently dropped at publish time.
 */
function resolveImageUrl(
  images: readonly { url: string }[],
  frontmatterImage?: string,
): { ok: true; image_url: string | null } | { ok: false; error: string } {
  const candidates = [...images.map((i) => i.url)];
  if (frontmatterImage) candidates.push(frontmatterImage);
  const unique = [...new Set(candidates)];

  if (unique.length > 1) {
    return {
      ok: false,
      error:
        `A post can attach one image, but ${unique.length} were found (${unique.join(', ')}). ` +
        'Remove the extras (LinkedIn takes a single image per share).',
    };
  }
  const url = unique[0];
  if (!url) return { ok: true, image_url: null };
  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      error: `Image URL must be an absolute http(s) URL: ${url}`,
    };
  }
  return { ok: true, image_url: url };
}

/**
 * Media wins over a link card: derive the persisted/preview link-card view once
 * the post's single image is resolved. When an image is present the link card
 * is suppressed and its URL is reported as `dropped_link_url` (same semantics
 * as `RenderResult.dropped_link_url`).
 */
function linkCardView(
  rendered: RenderResult,
  imageUrl: string | null,
): { has_link_card: boolean; link_url: string | null; dropped_link_url: string | null } {
  const hasImage = imageUrl !== null;
  return {
    has_link_card: !hasImage && rendered.has_link_card,
    link_url: hasImage ? null : rendered.link_url,
    dropped_link_url: hasImage
      ? (rendered.link_url ?? rendered.dropped_link_url)
      : rendered.dropped_link_url,
  };
}

/** Render Markdown and enforce the post length cap (2,950 — a safety margin under LinkedIn's documented 3,000) and image rules. */
function renderForPost(
  markdown: string,
  frontmatterImage?: string,
): { ok: true; out: RenderOutput } | { ok: false; error: string } {
  const rendered = renderMarkdown(markdown);
  if (rendered.char_count > LINKEDIN_MAX_CHARS) {
    return {
      ok: false,
      error: `Post is ${rendered.char_count} characters; the ${LINKEDIN_MAX_CHARS}-character cap is a safety margin under LinkedIn's 3,000`,
    };
  }
  const image = resolveImageUrl(rendered.images, frontmatterImage);
  if (!image.ok) return { ok: false, error: image.error };
  // A post is empty only when there is neither text nor a resolved image; an
  // image-only post is valid (LinkedIn defaults an empty commentary to "").
  if (rendered.char_count === 0 && image.image_url === null) {
    return { ok: false, error: 'Post is empty' };
  }
  const link = linkCardView(rendered, image.image_url);
  return {
    ok: true,
    out: {
      rendered_text: rendered.text,
      char_count: rendered.char_count,
      has_link_card: link.has_link_card,
      link_url: link.link_url,
      image_url: image.image_url,
      dropped_link_url: link.dropped_link_url,
    },
  };
}

interface PostInput {
  markdown?: unknown;
  scheduled_at?: unknown;
  first_comment?: unknown;
  image_url?: unknown;
}

interface CommentOutput {
  first_comment: string | null;
  first_comment_text: string | null;
}

/**
 * Render the optional first comment with the SAME renderer as the post body, so
 * the preview and the payload cannot drift. Absent/blank input means "no
 * comment" (both fields null) rather than an error, so a post can clear it.
 */
function renderFirstComment(
  input: unknown,
): { ok: true; out: CommentOutput } | { ok: false; error: string } {
  if (input === undefined || input === null) {
    return { ok: true, out: { first_comment: null, first_comment_text: null } };
  }
  if (typeof input !== 'string') {
    return { ok: false, error: 'first_comment must be a string' };
  }
  if (input.trim() === '') {
    return { ok: true, out: { first_comment: null, first_comment_text: null } };
  }
  const rendered = renderMarkdown(input);
  if (rendered.char_count === 0) {
    return { ok: true, out: { first_comment: null, first_comment_text: null } };
  }
  if (rendered.char_count > LINKEDIN_MAX_COMMENT_CHARS) {
    return {
      ok: false,
      error: `First comment is ${rendered.char_count} characters; LinkedIn allows ${LINKEDIN_MAX_COMMENT_CHARS}`,
    };
  }
  return { ok: true, out: { first_comment: input, first_comment_text: rendered.text } };
}

/** Shared create-posts logic for POST /api/posts and POST /api/agent/posts. */
async function handleCreatePosts(c: Context<{ Bindings: Env }>, body: Record<string, unknown>) {
  const repo = new Repo(c.env.DB);
  await repo.init();

  const raw = body['posts'];
  const items: PostInput[] = Array.isArray(raw)
    ? (raw as PostInput[])
    : typeof body['markdown'] === 'string'
      ? [{ markdown: body['markdown'], scheduled_at: body['scheduled_at'], first_comment: body['first_comment'], image_url: body['image_url'] }]
      : [];

  if (items.length === 0) {
    return c.json({ error: 'Expected { posts: [{ markdown, scheduled_at }] }' }, 400);
  }

  const auth = await getAuthState(repo, c.env.TOKEN_ENCRYPTION_KEY);
  const authorUrn = auth?.personUrn ?? null;
  const defaultScheduled = body['default_scheduled_at'];

  const created = [];
  const errors: { index: number; error: string }[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const markdown = typeof item.markdown === 'string' ? item.markdown : '';
    const scheduled = item.scheduled_at ?? defaultScheduled;
    const schedule = validateScheduledAt(scheduled);
    if ('error' in schedule) {
      errors.push({ index: i, error: schedule.error });
      continue;
    }
    const imageUrl = item.image_url;
    if (imageUrl != null && typeof imageUrl !== 'string') {
      errors.push({ index: i, error: 'image_url must be a string' });
      continue;
    }
    const rendered = renderForPost(markdown, typeof imageUrl === 'string' ? imageUrl : undefined);
    if (!rendered.ok) {
      errors.push({ index: i, error: rendered.error });
      continue;
    }
    const comment = renderFirstComment(item.first_comment);
    if (!comment.ok) {
      errors.push({ index: i, error: comment.error });
      continue;
    }
    const data: CreatePostData = {
      markdown,
      rendered_text: rendered.out.rendered_text,
      char_count: rendered.out.char_count,
      has_link_card: rendered.out.has_link_card,
      link_url: rendered.out.link_url,
      image_url: rendered.out.image_url,
      author_urn: authorUrn,
      scheduled_at: schedule.iso,
      first_comment: comment.out.first_comment,
      first_comment_text: comment.out.first_comment_text,
    };
    created.push(await repo.createPost(data));
  }

  const status = created.length > 0 ? 200 : 400;
  return c.json({ posts: created, errors }, status);
}

// ---------- health ----------

app.get('/health', (c) =>
  c.json({ ok: true, name: 'linkedin-poster-worker', now: new Date().toISOString() }),
);

app.get('/', (c) => c.json({ ok: true, endpoints: ['/health', '/api/auth', '/api/posts', '/api/settings', '/api/ai'] }));

// ---------- auth ----------

/**
 * Operator login: `{ password }` -> stateless bearer session token.
 * Public by design, protected by the password check plus the per-IP throttle
 * (`loginThrottle.ts`: per-isolate memory plus the durable D1 `login_attempts`
 * table).
 */
app.post('/api/auth/login', async (c) => {
  if (!isAuthConfigured(c.env)) {
    // Local dev exception: no gate, so hand the SPA a sentinel token (any
    // non-empty password) instead of locking the UI behind a login that cannot
    // succeed. Requires the full local-only dev bypass: ENVIRONMENT=dev, no
    // AUTH_SECRET, a local APP_URL and a local request hostname (see gate.ts).
    if (isDevBypass(c.env, c.req.url)) {
      const body = await c.req.json().catch(() => null);
      const password = body && typeof body === 'object' ? (body as { password?: unknown }).password : undefined;
      if (typeof password !== 'string' || password.length === 0) {
        return c.json({ error: 'invalid_credentials', message: 'Invalid credentials' }, 401);
      }
      return c.json({
        token: 'dev-bypass',
        token_type: 'Bearer',
        expires_at: null,
        expires_in: 0,
        dev_bypass: true,
      });
    }
    return c.json(
      {
        error: 'auth_not_configured',
        message: 'This worker has no APP_PASSWORD/AUTH_SECRET set, so password login is disabled.',
      },
      503,
    );
  }

  const clientKey = c.req.header('cf-connecting-ip') ?? 'unknown';
  // The throttle check (memory, then D1) runs before any password comparison.
  const throttle = await checkLoginThrottle(c.env.DB, clientKey);
  if (throttle.status === 'limited') {
    return c.json(
      { error: 'too_many_attempts', message: 'Too many failed logins. Try again later.' },
      429,
      { 'Retry-After': String(throttle.retryAfter) },
    );
  }
  if (throttle.status === 'unavailable') {
    // Fail closed: if the durable counter cannot be read, refuse the login rather
    // than let an attacker defeat throttling by making D1 fail.
    return c.json(
      {
        error: 'throttle_unavailable',
        message: 'Brute-force protection is temporarily unavailable, so login is refused.',
      },
      503,
      { 'Retry-After': '30' },
    );
  }

  const body = await c.req.json().catch(() => null);
  const password = body && typeof body === 'object' ? (body as { password?: unknown }).password : undefined;
  if (!(await passwordMatches(c.env, password))) {
    await recordFailedLogin(c.env.DB, clientKey);
    return c.json({ error: 'invalid_credentials', message: 'Invalid credentials' }, 401);
  }

  await clearFailedLogins(c.env.DB, clientKey);
  const ttl = resolveSessionTtlSeconds(c.env);
  const { token, payload } = await createSessionToken(c.env.AUTH_SECRET as string, ttl);
  return c.json({
    token,
    token_type: 'Bearer',
    expires_at: new Date(payload.exp * 1000).toISOString(),
    expires_in: ttl,
  });
});

/** Tokens are stateless; logout just tells the SPA/CLI to drop its token. */
app.post('/api/auth/logout', (c) => c.json({ ok: true }));

app.get('/api/auth/status', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const auth = await getAuthState(repo, c.env.TOKEN_ENCRYPTION_KEY);
  if (!auth) {
    return c.json({
      connected: false,
      person_urn: null,
      name: null,
      token_expires_at: null,
      days_until_expiry: null,
      expires_soon: false,
      connected_at: null,
    });
  }
  const expiresAt = auth.tokenExpiresAt ? new Date(auth.tokenExpiresAt) : null;
  const days = expiresAt ? Math.ceil((expiresAt.getTime() - Date.now()) / 86_400_000) : null;
  return c.json({
    connected: true,
    person_urn: auth.personUrn,
    name: auth.name,
    token_expires_at: auth.tokenExpiresAt,
    days_until_expiry: days,
    expires_soon: days !== null && days <= 7,
    connected_at: auth.connectedAt,
  });
});

app.get('/api/auth/login', async (c) => {
  // The state is a stateless HMAC-signed timestamp (see `oauth.ts`), so this
  // public route performs no D1 writes at all.
  const secret = oauthStateSecret(c.env);
  if (!secret) {
    return c.json(
      {
        error: 'auth_not_configured',
        message: 'AUTH_SECRET (or LINKEDIN_CLIENT_SECRET in dev) is not set, so the LinkedIn OAuth flow cannot be started.',
      },
      503,
    );
  }
  const state = await createOAuthState(secret);
  const url = buildAuthorizeUrl(c.env.LINKEDIN_CLIENT_ID, c.env.LINKEDIN_REDIRECT_URI, state);
  return c.redirect(url);
});

app.get('/api/auth/callback', async (c) => {
  const appUrl = c.env.APP_URL || 'http://localhost:5173';
  const code = c.req.query('code');
  const state = c.req.query('state');
  const error = c.req.query('error');
  const errorDescription = c.req.query('error_description');

  if (error) {
    return c.redirect(`${appUrl}/auth/error?message=${encodeURIComponent(errorDescription || error)}`);
  }
  if (!code || !state) {
    return c.redirect(`${appUrl}/auth/error?message=${encodeURIComponent('Missing code or state')}`);
  }

  const fail = (message: string) =>
    c.redirect(`${appUrl}/auth/error?message=${encodeURIComponent(message)}`);

  const valid = await verifyOAuthState(oauthStateSecret(c.env), state);
  if (!valid) {
    return fail('Invalid or expired OAuth state');
  }

  // Fail closed: without a usable key the token would be encrypted with a key
  // derived from the empty/short string (the repo is public). Refuse to connect.
  if (!isTokenEncryptionKeyValid(c.env.TOKEN_ENCRYPTION_KEY)) {
    return fail(
      'auth_not_configured: TOKEN_ENCRYPTION_KEY must be set to at least 32 characters to connect LinkedIn.',
    );
  }

  const repo = new Repo(c.env.DB);
  await repo.init();

  try {
    const token = await exchangeCode({
      code,
      clientId: c.env.LINKEDIN_CLIENT_ID,
      clientSecret: c.env.LINKEDIN_CLIENT_SECRET,
      redirectUri: c.env.LINKEDIN_REDIRECT_URI,
    });
    const claims = token.id_token ? decodeIdToken(token.id_token) : {};
    const personUrn = claims.sub ? `urn:li:person:${claims.sub}` : null;

    // Identity pinning: once a connection exists, only that same LinkedIn member
    // may replace it. A different member is refused and the stored connection is
    // left untouched. First-time connect (no stored auth record) stays open.
    const existing = await repo.getSetting<{ person_urn?: string | null }>('auth');
    if (existing && personUrn !== (existing.person_urn ?? null)) {
      return fail(
        'This LinkedIn member does not match the connected account. Disconnect LinkedIn first to connect a different member.',
      );
    }

    const ciphertext = await encryptToken(c.env.TOKEN_ENCRYPTION_KEY, token.access_token);
    const expiresAt = new Date(Date.now() + (token.expires_in || 5_184_000) * 1000).toISOString();

    // `refresh_token` is deliberately not stored: nothing reads it and it would
    // otherwise sit in plaintext next to the encrypted access token.
    await repo.setSetting('auth', {
      access_token_ciphertext: ciphertext,
      person_urn: personUrn,
      name: claims.name ?? null,
      token_expires_at: expiresAt,
      connected_at: new Date().toISOString(),
    });
    // A fresh token unblocks posts parked in AUTH_NEEDED: put them back in the
    // queue so the next scheduler run publishes them without a manual edit.
    await repo.requeueAuthNeeded();

    return c.redirect(`${appUrl}/auth/success`);
  } catch (err) {
    return fail((err as Error).message);
  }
});

app.post('/api/auth/disconnect', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  await repo.setSetting('auth', null);
  return c.json({ ok: true });
});

// ---------- posts ----------

app.get('/api/posts', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const statusParam = c.req.query('status');
  const posts = await repo.listPosts(
    statusParam && ['PENDING', 'POSTING', 'POSTED', 'FAILED', 'AUTH_NEEDED'].includes(statusParam)
      ? (statusParam as 'PENDING' | 'POSTING' | 'POSTED' | 'FAILED' | 'AUTH_NEEDED')
      : undefined,
  );
  return c.json({ posts });
});

app.get('/api/posts/:id', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const post = await repo.getPost(c.req.param('id'));
  if (!post) return c.json({ error: 'Post not found' }, 404);
  return c.json({ post });
});

app.post('/api/posts', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);
  return handleCreatePosts(c, body as Record<string, unknown>);
});

app.post('/api/posts/parse', async (c) => {
  const body = await c.req.json().catch(() => null);
  const content = body && typeof body['content'] === 'string' ? body['content'] : '';
  if (!content) return c.json({ error: 'Expected { content: "<markdown file contents>" }' }, 400);

  const { posts, warnings } = splitMarkdownFile(content);
  const drafts = posts.map((p) => {
    const rendered = renderMarkdown(p.markdown);
    const comment = p.first_comment ? renderMarkdown(p.first_comment) : null;
    const image = resolveImageUrl(rendered.images, p.image);
    const image_url = image.ok ? image.image_url : (p.image ?? rendered.images[0]?.url ?? null);
    const link = linkCardView(rendered, image_url);
    return {
      markdown: p.markdown,
      scheduled_at: p.scheduled_at ?? null,
      rendered_text: rendered.text,
      char_count: rendered.char_count,
      has_link_card: link.has_link_card,
      link_url: link.link_url,
      dropped_link_url: link.dropped_link_url,
      images: rendered.images,
      image_url,
      frontmatter_image: p.image ?? null,
      image_error: image.ok ? null : image.error,
      too_long: rendered.char_count > LINKEDIN_MAX_CHARS,
      first_comment: p.first_comment ?? null,
      first_comment_text: comment?.text ?? null,
      first_comment_too_long: (comment?.char_count ?? 0) > LINKEDIN_MAX_COMMENT_CHARS,
      frontmatter: p.frontmatter,
    };
  });
  return c.json({ posts: drafts, warnings });
});

app.post('/api/posts/upload', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Expected { content: "<markdown file contents>" }' }, 400);
  }
  return handleUploadPosts(c, body as Record<string, unknown>);
});

/** Shared by POST /api/posts/upload and its agent twin POST /api/agent/posts/upload. */
async function handleUploadPosts(c: Context<{ Bindings: Env }>, body: Record<string, unknown>) {
  const content = typeof body['content'] === 'string' ? body['content'] : '';
  if (!content) return c.json({ error: 'Expected { content: "<markdown file contents>" }' }, 400);

  const repo = new Repo(c.env.DB);
  await repo.init();
  const { posts, warnings } = splitMarkdownFile(content);
  const defaultScheduled = body['default_scheduled_at'];
  const auth = await getAuthState(repo, c.env.TOKEN_ENCRYPTION_KEY);
  const authorUrn = auth?.personUrn ?? null;

  const created = [];
  const errors: { index: number; error: string }[] = [];

  for (let i = 0; i < posts.length; i++) {
    const draft = posts[i]!;
    const scheduled = draft.scheduled_at ?? defaultScheduled;
    const schedule = validateScheduledAt(scheduled);
    if ('error' in schedule) {
      errors.push({ index: i, error: schedule.error });
      continue;
    }
    const rendered = renderForPost(draft.markdown, draft.image);
    if (!rendered.ok) {
      errors.push({ index: i, error: rendered.error });
      continue;
    }
    const comment = renderFirstComment(draft.first_comment);
    if (!comment.ok) {
      errors.push({ index: i, error: comment.error });
      continue;
    }
    created.push(
      await repo.createPost({
        markdown: draft.markdown,
        rendered_text: rendered.out.rendered_text,
        char_count: rendered.out.char_count,
        has_link_card: rendered.out.has_link_card,
        link_url: rendered.out.link_url,
        image_url: rendered.out.image_url,
        author_urn: authorUrn,
        scheduled_at: schedule.iso,
        first_comment: comment.out.first_comment,
        first_comment_text: comment.out.first_comment_text,
      }),
    );
  }

  return c.json({ posts: created, errors, warnings }, created.length > 0 ? 200 : 400);
}

app.patch('/api/posts/:id', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);

  const explicitImage = body['image_url'];
  if (explicitImage !== undefined && explicitImage !== null && typeof explicitImage !== 'string') {
    return c.json({ error: 'image_url must be a string or null' }, 400);
  }

  const existing = await repo.getPost(c.req.param('id'));
  if (!existing) return c.json({ error: 'Post not found' }, 404);

  const updates: Partial<CreatePostData> = {};
  if (typeof body['markdown'] === 'string') {
    const rendered = renderMarkdown(body['markdown']);
    if (rendered.char_count > LINKEDIN_MAX_CHARS) {
      return c.json({ error: `Post is ${rendered.char_count} characters; the ${LINKEDIN_MAX_CHARS}-character cap is a safety margin under LinkedIn's 3,000` }, 400);
    }

    let imageUrl: string | null;
    if (rendered.images.length > 0 || explicitImage !== undefined) {
      const image = resolveImageUrl(
        rendered.images,
        typeof explicitImage === 'string' ? explicitImage : undefined,
      );
      if (!image.ok) return c.json({ error: image.error }, 400);
      imageUrl = image.image_url;
    } else {
      imageUrl = existing.image_url;
    }

    if (rendered.char_count === 0 && imageUrl === null) {
      return c.json({ error: 'Post is empty' }, 400);
    }

    const link = linkCardView(rendered, imageUrl);
    updates.markdown = body['markdown'];
    updates.rendered_text = rendered.text;
    updates.char_count = rendered.char_count;
    updates.has_link_card = link.has_link_card;
    updates.link_url = link.link_url;
    updates.image_url = imageUrl;
  } else if (explicitImage !== undefined) {
    const rendered = renderMarkdown(existing.markdown);
    const image = resolveImageUrl(
      rendered.images,
      typeof explicitImage === 'string' ? explicitImage : undefined,
    );
    if (!image.ok) return c.json({ error: image.error }, 400);
    if (rendered.char_count === 0 && image.image_url === null) {
      return c.json({ error: 'Post is empty' }, 400);
    }
    const link = linkCardView(rendered, image.image_url);
    updates.image_url = image.image_url;
    updates.has_link_card = link.has_link_card;
    updates.link_url = link.link_url;
  }
  if (body['scheduled_at'] !== undefined) {
    const schedule = validateScheduledAt(body['scheduled_at']);
    if ('error' in schedule) return c.json({ error: schedule.error }, 400);
    updates.scheduled_at = schedule.iso;
  }
  if (body['first_comment'] !== undefined) {
    const comment = renderFirstComment(body['first_comment']);
    if (!comment.ok) return c.json({ error: comment.error }, 400);
    updates.first_comment = comment.out.first_comment;
    updates.first_comment_text = comment.out.first_comment_text;
  }
  if (Object.keys(updates).length === 0) {
    return c.json(
      { error: 'Nothing to update (provide markdown, first_comment, image_url, and/or scheduled_at)' },
      400,
    );
  }

  const result = await repo.updatePost(c.req.param('id'), updates);
  if ('error' in result) return c.json({ error: result.error }, result.status);
  return c.json({ post: result.post });
});

app.delete('/api/posts/:id', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const result = await repo.deletePost(c.req.param('id'));
  if ('error' in result) return c.json({ error: result.error }, result.status);
  return c.json({ ok: true });
});

// ---------- stats ----------

app.get('/api/stats', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  return c.json(await repo.stats(Number(c.env.DEFAULT_DAILY_CAP || '5')));
});

// ---------- settings ----------

app.get('/api/settings', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  return c.json(await repo.getSettings());
});

app.put('/api/settings', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);

  const current = await repo.getSettings();
  const next: UserSettings = { ...current };

  if (body['timezone'] !== undefined) {
    if (typeof body['timezone'] !== 'string') return c.json({ error: 'timezone must be a string' }, 400);
    next.timezone = body['timezone'];
  }
  if (body['preferred_time_slots'] !== undefined) {
    if (!Array.isArray(body['preferred_time_slots'])) return c.json({ error: 'preferred_time_slots must be an array' }, 400);
    for (const slot of body['preferred_time_slots']) {
      if (typeof slot !== 'string' || !/^\d{2}:\d{2}$/.test(slot)) {
        return c.json({ error: `Invalid time slot: ${slot} (expected "HH:mm")` }, 400);
      }
    }
    next.preferred_time_slots = body['preferred_time_slots'];
  }
  if (body['ai_provider'] !== undefined) {
    if (body['ai_provider'] !== 'deepseek' && body['ai_provider'] !== 'ollama') {
      return c.json({ error: 'ai_provider must be "deepseek" or "ollama"' }, 400);
    }
    next.ai_provider = body['ai_provider'];
  }
  if (body['ai_model'] !== undefined) {
    if (typeof body['ai_model'] !== 'string') return c.json({ error: 'ai_model must be a string' }, 400);
    next.ai_model = body['ai_model'];
  }

  await repo.setSetting('prefs', next);
  return c.json(next);
});

// ---------- ai ----------

app.post('/api/ai', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);
  const action = body['action'];
  if (!AI_ACTIONS.includes(action as AIAction)) {
    return c.json({ error: `action must be one of: ${AI_ACTIONS.join(', ')}` }, 400);
  }

  const repo = new Repo(c.env.DB);
  await repo.init();
  const settings = await repo.getSettings();
  const provider = body['provider'] === 'ollama' ? 'ollama' : settings.ai_provider;
  const cfg = resolveProvider(provider, settings.ai_model, c.env.DEEPSEEK_API_KEY);

  const req: AIRequest = {
    action: action as AIAction,
    markdown: typeof body['markdown'] === 'string' ? body['markdown'] : undefined,
    notes: typeof body['notes'] === 'string' ? body['notes'] : undefined,
    tone: typeof body['tone'] === 'string' ? body['tone'] : undefined,
    provider,
  };

  try {
    const result = await runAI(req, cfg);
    return c.json(result);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});

// ---------- agent / CLI ----------
// The agent namespace is gated by AGENT_TOKEN in `gate.ts` — no per-route check.

app.post('/api/agent/posts', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);
  return handleCreatePosts(c, body as Record<string, unknown>);
});

app.post('/api/agent/posts/upload', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Expected { content: "<markdown file contents>" }' }, 400);
  }
  return handleUploadPosts(c, body as Record<string, unknown>);
});

// ---------- dev-only debug ----------

app.post('/api/debug/run-scheduler', async (c) => {
  // Explicit opt-in only: the committed ENVIRONMENT=dev default is not enough,
  // so a misconfigured deploy cannot expose a route that publishes posts.
  if (c.env.ENABLE_DEBUG_SCHEDULER !== 'true') return c.json({ error: 'Not found' }, 404);
  const result = await runScheduler(c.env);
  return c.json(result);
});

// ---------- exports ----------

/** Exported for tests; the default export is what the Worker runtime uses. */
export { app };

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduler(env));
  },
};
