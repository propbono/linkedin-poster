import {
  LINKEDIN_MAX_CHARS,
  LINKEDIN_MAX_COMMENT_CHARS,
  normalizeScheduledAt,
  renderMarkdown,
  type RenderResult,
} from '@linkedin-poster/render';

/**
 * Validate a `scheduled_at` input and normalize it to a UTC ISO string. The
 * normalized form is what must be stored: `getDuePosts` compares it as a string
 * against `now.toISOString()`, so offsets and missing milliseconds would
 * otherwise publish early, late, or a cron tick off.
 */
export function validateScheduledAt(value: unknown): { iso: string } | { error: string } {
  if (typeof value !== 'string' || value.trim() === '') {
    return { error: 'scheduled_at must be an ISO string' };
  }
  const iso = normalizeScheduledAt(value);
  if (!iso) return { error: `Invalid scheduled_at date: ${value}` };
  return { iso };
}

export interface RenderOutput {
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
export function resolveImageUrl(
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
export function linkCardView(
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
export function renderForPost(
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


export interface CommentOutput {
  first_comment: string | null;
  first_comment_text: string | null;
}

/**
 * Render the optional first comment with the SAME renderer as the post body, so
 * the preview and the payload cannot drift. Absent/blank input means "no
 * comment" (both fields null) rather than an error, so a post can clear it.
 */
export function renderFirstComment(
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
