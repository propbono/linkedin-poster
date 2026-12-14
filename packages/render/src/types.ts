/**
 * LinkedIn post lifecycle status.
 *
 * `POSTING` is the short-lived claim a scheduler run takes before calling
 * LinkedIn, so two overlapping runs cannot publish the same post. A `POSTING`
 * row older than the stale-claim window is treated as abandoned and reclaimed.
 */
export type PostStatus = 'PENDING' | 'POSTING' | 'POSTED' | 'FAILED' | 'AUTH_NEEDED';

/**
 * Outcome of the optional first comment, tracked **separately** from
 * `Post.status` so a failed comment can never make a published post look failed.
 * `null` means no comment was requested (or it has not been attempted yet).
 */
export type FirstCommentStatus = 'POSTED' | 'FAILED';

/** A queued post as stored in D1. */
export interface Post {
  id: string;
  markdown: string;
  rendered_text: string;
  char_count: number;
  has_link_card: boolean;
  link_url: string | null;
  /**
   * Source image for the post (absolute http(s) URL), or null for a text/link
   * post. LinkedIn's `feedshare-image` path attaches at most one image, and a
   * post with an image never carries a link card (see `RenderResult`).
   */
  image_url: string | null;
  /** R2 key of the downloaded binary once it has been stored (null before). */
  image_r2_key: string | null;
  /** LinkedIn digitalmedia asset URN from the upload registration (null before). */
  linkedin_asset_urn: string | null;
  author_urn: string | null;
  /** Always a millisecond-precision UTC ISO string (normalized at write time). */
  scheduled_at: string;
  status: PostStatus;
  /** Transient publish attempts so far; drives the retry backoff and cap. */
  publish_attempts: number;
  /** Earliest time the next retry may run (null = no pending backoff). */
  next_attempt_at: string | null;
  linkedin_post_id: string | null;
  linkedin_post_urn: string | null;
  error_log: string | null;
  posted_at: string | null;
  /** Raw Markdown of the optional first comment (null = no comment). */
  first_comment: string | null;
  /** The exact plain text posted as the comment (rendered once, at create/update time). */
  first_comment_text: string | null;
  /** Comment outcome only — independent of `status`. */
  first_comment_status: FirstCommentStatus | null;
  /** Comment failure message only — independent of `error_log`. */
  first_comment_error: string | null;
  /** `x-restli-id` of the created comment, once posted. */
  first_comment_id: string | null;
  first_comment_posted_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Minimal input required to create a post (Markdown is rendered server-side). */
export interface CreatePostInput {
  markdown: string;
  scheduled_at: string;
  /** Optional Markdown for the first comment (posted right after the share). */
  first_comment?: string | null;
  /**
   * Optional image URL for a post whose Markdown body has no image reference.
   * Input-only transport; the worker resolves it against the body and persists
   * the result on the created post's `image_url`. LinkedIn attaches at most one
   * image, so a body reference plus this field is rejected as ambiguous.
   */
  image_url?: string;
}

/**
 * An image reference extracted from a Markdown body.
 *
 * Deliberately carries the URL only: LinkedIn's `feedshare-image` path has no
 * reliable alt-text field, so nothing here claims one.
 */
export interface ImageAttachment {
  /** Image location as written in the Markdown (`https://…`). */
  url: string;
}

/** A single post parsed out of an uploaded Markdown file. */
export interface MarkdownPostDraft {
  /** Raw Markdown body (frontmatter stripped). */
  markdown: string;
  /** Parsed per-post frontmatter, if any. */
  frontmatter: Record<string, string>;
  /** Optional scheduled_at from frontmatter (`scheduled_at` or `scheduledAt`). */
  scheduled_at?: string;
  /** Optional first-comment Markdown from frontmatter (`first_comment`). */
  first_comment?: string;
  /** Optional image URL from frontmatter (`image`, `image_url`, `imageUrl` or `picture`). */
  image?: string;
}

/** Result of rendering one Markdown source to LinkedIn plain text. */
export interface RenderResult {
  /** The exact plain text that will be sent to LinkedIn (ugcPosts shareCommentary.text). */
  text: string;
  /**
   * Character count in UTF-16 code units (`String#length`) — a conservative
   * upper bound on code points and grapheme clusters. LinkedIn's exact
   * counting rule is not documented; see `LINKEDIN_MAX_CHARS` for the margin.
   */
  char_count: number;
  /** All non-image URLs found in the source, in order. */
  urls: string[];
  /** True when the post contains exactly one URL and no image (link card). */
  has_link_card: boolean;
  /** The single URL to use for the link card, if has_link_card. */
  link_url: string | null;
  /** Image references found in the source, in order. LinkedIn attaches at most one. */
  images: ImageAttachment[];
  /**
   * The URL that *would* have been a link card but was dropped because the post
   * also carries an image. `shareContent` cannot hold both a link card and
   * media, and media wins (see README). Null when nothing was dropped.
   */
  dropped_link_url: string | null;
}

/** LinkedIn's documented post-character cap (the counting rule is not published). */
export const LINKEDIN_DOCUMENTED_MAX_CHARS = 3000;

/**
 * Safety margin under the documented cap, covering the uncertainty between our
 * conservative UTF-16 code-unit count and LinkedIn's own counting rule.
 */
export const LINKEDIN_CHAR_SAFETY_MARGIN = 50;

/**
 * Post length cap enforced by this app: the documented 3,000 limit minus the
 * safety margin (2,950), compared against `RenderResult.char_count` (UTF-16
 * code units).
 */
export const LINKEDIN_MAX_CHARS = LINKEDIN_DOCUMENTED_MAX_CHARS - LINKEDIN_CHAR_SAFETY_MARGIN;

/** LinkedIn caps a comment's text at 1,250 characters (v2 socialActions comments). */
export const LINKEDIN_MAX_COMMENT_CHARS = 1250;

export type AIProvider = 'deepseek' | 'ollama';

export type AIAction = 'draft' | 'rewrite' | 'shorten' | 'tone' | 'hook';

export interface AIRequest {
  action: AIAction;
  /** Source Markdown to transform (required for rewrite/shorten/tone/hook). */
  markdown?: string;
  /** Free-form notes / bullet points for `draft`. */
  notes?: string;
  /** Desired tone for `tone` (e.g. "professional", "casual", "bold"). */
  tone?: string;
  /** Override the default provider for this single request. */
  provider?: AIProvider;
}

export interface AIResponse {
  markdown: string;
  provider: AIProvider;
  model: string;
}

export interface UserSettings {
  timezone: string;
  /** Preferred posting times as "HH:mm" (24h) strings. */
  preferred_time_slots: string[];
  ai_provider: AIProvider;
  /** Optional model override. Empty = provider default. */
  ai_model: string;
}

export const DEFAULT_SETTINGS: UserSettings = {
  timezone: 'UTC',
  preferred_time_slots: ['09:00'],
  ai_provider: 'deepseek',
  ai_model: '',
};

export interface AuthStatus {
  connected: boolean;
  person_urn: string | null;
  name: string | null;
  token_expires_at: string | null;
  days_until_expiry: number | null;
  expires_soon: boolean;
  connected_at: string | null;
}

export interface Stats {
  pending: number;
  /** In-flight claims (rows currently being published by a scheduler run). */
  posting: number;
  posted: number;
  failed: number;
  auth_needed: number;
  posted_today: number;
  daily_cap: number;
}

/** A parsed markdown file (one or more posts separated by `---`). */
export interface MarkdownFileResult {
  posts: MarkdownPostDraft[];
  warnings: string[];
}
