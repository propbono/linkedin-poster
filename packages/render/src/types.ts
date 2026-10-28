/** LinkedIn post lifecycle status. */
export type PostStatus = 'PENDING' | 'POSTED' | 'FAILED' | 'AUTH_NEEDED';

/** A queued post as stored in D1. */
export interface Post {
  id: string;
  markdown: string;
  rendered_text: string;
  char_count: number;
  has_link_card: boolean;
  link_url: string | null;
  author_urn: string | null;
  scheduled_at: string;
  status: PostStatus;
  linkedin_post_id: string | null;
  linkedin_post_urn: string | null;
  error_log: string | null;
  posted_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Minimal input required to create a post (Markdown is rendered server-side). */
export interface CreatePostInput {
  markdown: string;
  scheduled_at: string;
}

/** A single post parsed out of an uploaded Markdown file. */
export interface MarkdownPostDraft {
  /** Raw Markdown body (frontmatter stripped). */
  markdown: string;
  /** Parsed per-post frontmatter, if any. */
  frontmatter: Record<string, string>;
  /** Optional scheduled_at from frontmatter (`scheduled_at` or `scheduledAt`). */
  scheduled_at?: string;
}

/** Result of rendering one Markdown source to LinkedIn plain text. */
export interface RenderResult {
  /** The exact plain text that will be sent to LinkedIn (ugcPosts shareCommentary.text). */
  text: string;
  /** Character count (Unicode code points), matching LinkedIn's 3,000-char limit. */
  char_count: number;
  /** All URLs found in the source, in order. */
  urls: string[];
  /** True when the post contains exactly one URL (eligible for a link card). */
  has_link_card: boolean;
  /** The single URL to use for the link card, if has_link_card. */
  link_url: string | null;
}

export const LINKEDIN_MAX_CHARS = 3000;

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
