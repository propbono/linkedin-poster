import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  LINKEDIN_MAX_CHARS,
  LINKEDIN_MAX_COMMENT_CHARS,
  renderMarkdown,
  splitMarkdownFile,
} from '@linkedin-poster/render';
import type { Env } from '../env';
import { Repo, type CreatePostData } from '../db';
import { getAuthState } from '../scheduler';
import {
  linkCardView,
  renderFirstComment,
  renderForPost,
  resolveImageUrl,
  validateScheduledAt,
} from '../domain/postRendering';

export const postsRoutes = new Hono<{ Bindings: Env }>();

/** Shared create-posts logic for POST /api/posts and POST /api/agent/posts. */
export async function handleCreatePosts(c: Context<{ Bindings: Env }>, body: Record<string, unknown>) {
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

export interface PostInput {
  markdown?: unknown;
  scheduled_at?: unknown;
  first_comment?: unknown;
  image_url?: unknown;
}


/** Shared by POST /api/posts/upload and its agent twin POST /api/agent/posts/upload. */
export async function handleUploadPosts(c: Context<{ Bindings: Env }>, body: Record<string, unknown>) {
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

// ---------- posts ----------

postsRoutes.get('/api/posts', async (c) => {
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

postsRoutes.get('/api/posts/:id', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const post = await repo.getPost(c.req.param('id'));
  if (!post) return c.json({ error: 'Post not found' }, 404);
  return c.json({ post });
});

postsRoutes.post('/api/posts', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);
  return handleCreatePosts(c, body as Record<string, unknown>);
});

postsRoutes.post('/api/posts/parse', async (c) => {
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

postsRoutes.post('/api/posts/upload', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Expected { content: "<markdown file contents>" }' }, 400);
  }
  return handleUploadPosts(c, body as Record<string, unknown>);
});

postsRoutes.patch('/api/posts/:id', async (c) => {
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

postsRoutes.delete('/api/posts/:id', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const result = await repo.deletePost(c.req.param('id'));
  if ('error' in result) return c.json({ error: result.error }, result.status);
  return c.json({ ok: true });
});

// ---------- stats ----------

postsRoutes.get('/api/stats', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  return c.json(await repo.stats(Number(c.env.DEFAULT_DAILY_CAP || '5')));
});
