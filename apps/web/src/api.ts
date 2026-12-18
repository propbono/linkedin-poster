import { useQuery } from '@tanstack/react-query';
import type {
  AIRequest,
  AIResponse,
  AuthStatus,
  CreatePostInput,
  Post,
  PostStatus,
  Stats,
  UserSettings,
} from '@linkedin-poster/render';
import { clearSessionToken, getSessionToken } from './auth';

/**
 * API client for the worker. In dev, requests go through the Vite proxy
 * (same origin). In production, set VITE_API_URL to the worker's URL.
 *
 * Every call carries the operator session token; a 401 clears it and the app
 * falls back to the login screen (see `AuthGate`).
 */
const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getSessionToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) clearSessionToken();
    throw new ApiError(
      (body as { error?: string; message?: string }).message ??
        (body as { error?: string }).error ??
        `Request failed (${res.status})`,
      res.status,
    );
  }
  return body as T;
}

// ---------- auth ----------

export interface LoginResponse {
  token: string;
  token_type: string;
  /** `null` in the local-dev bypass (no gate configured). */
  expires_at: string | null;
  expires_in: number;
  /** True when the worker runs with the gate off (dev + no AUTH_SECRET + local APP_URL + local host). */
  dev_bypass?: boolean;
}

/**
 * Absolute URL that starts the LinkedIn OAuth flow. The worker lives at a
 * separate origin from the SPA in production, so this cannot be a same-origin
 * relative path.
 */
export function oauthStartUrl(): string {
  const base = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
  return `${base}/api/auth/login`;
}

/** Exchange the operator password for a session token. */
export function login(password: string) {
  return request<LoginResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

/** Drop the local token. Tokens are stateless, so this is all that is needed. */
export function signOut(): void {
  clearSessionToken();
}

// ---------- queries ----------

export function useStats() {
  return useQuery({ queryKey: ['stats'], queryFn: () => request<Stats>('/api/stats') });
}

export function usePosts(status?: PostStatus) {
  return useQuery({
    queryKey: ['posts', status ?? 'all'],
    queryFn: () =>
      request<{ posts: Post[] }>(status ? `/api/posts?status=${status}` : '/api/posts').then(
        (r) => r.posts,
      ),
  });
}

export function usePost(id: string | undefined) {
  return useQuery({
    queryKey: ['post', id],
    queryFn: () => request<{ post: Post }>(`/api/posts/${id}`).then((r) => r.post),
    enabled: !!id,
  });
}

export function useAuthStatus() {
  return useQuery({
    queryKey: ['auth'],
    queryFn: () => request<AuthStatus>('/api/auth/status'),
  });
}

export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => request<UserSettings>('/api/settings'),
  });
}

// ---------- api functions (for mutations) ----------

export interface ParseDraft {
  markdown: string;
  scheduled_at: string | null;
  rendered_text: string;
  char_count: number;
  has_link_card: boolean;
  link_url: string | null;
  /** Image references found in the body (LinkedIn attaches at most one). */
  images: { url: string }[];
  /** The image this post would attach (body reference, else frontmatter `image`). */
  image_url: string | null;
  /** The raw frontmatter image (`image`/`image_url`/`imageUrl`/`picture`), if any. */
  frontmatter_image: string | null;
  /** URL that would have been a link card but was dropped because an image wins. */
  dropped_link_url: string | null;
  /** Set when the image references cannot be attached (e.g. more than one). */
  image_error: string | null;
  too_long: boolean;
  /** Optional first-comment Markdown from frontmatter. */
  first_comment: string | null;
  /** That comment rendered to the exact plain text that will be posted. */
  first_comment_text: string | null;
  first_comment_too_long: boolean;
  frontmatter: Record<string, string>;
}

export function parseMarkdownFile(content: string) {
  return request<{ posts: ParseDraft[]; warnings: string[] }>('/api/posts/parse', {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
}

export function createPosts(posts: CreatePostInput[]) {
  return request<{ posts: Post[]; errors: { index: number; error: string }[] }>('/api/posts', {
    method: 'POST',
    body: JSON.stringify({ posts }),
  });
}

export function updatePost(
  id: string,
  patch: { markdown?: string; scheduled_at?: string; first_comment?: string | null; image_url?: string | null },
) {
  return request<{ post: Post }>(`/api/posts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deletePost(id: string) {
  return request<{ ok: boolean }>(`/api/posts/${id}`, { method: 'DELETE' });
}

export function runAi(req: AIRequest) {
  return request<AIResponse>('/api/ai', { method: 'POST', body: JSON.stringify(req) });
}

export function saveSettings(settings: Partial<UserSettings>) {
  return request<UserSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });
}

export function disconnectLinkedIn() {
  return request<{ ok: boolean }>('/api/auth/disconnect', { method: 'POST' });
}

// ---------- time helpers ----------

const pad = (n: number) => String(n).padStart(2, '0');

/** UTC ISO string -> local "YYYY-MM-DDTHH:mm" for a datetime-local input. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** local "YYYY-MM-DDTHH:mm" -> UTC ISO string. */
export function fromLocalInput(local: string): string {
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/** Next occurrence (local time) of an "HH:mm" slot, as a UTC ISO string. */
export function nextSlotISO(slot: string): string {
  const [h, m] = slot.split(':').map(Number);
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h ?? 0, m ?? 0, 0, 0);
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

export function linkedinUrl(urn: string | null): string | null {
  return urn ? `https://www.linkedin.com/feed/update/${urn}` : null;
}

export function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

/**
 * Compact local timestamp for the LinkedIn card timeline: "17 Dec, 11:00".
 * Deterministic day-month order (not locale-dependent) so every card reads the
 * same way; empty string when there is no valid time to show.
 */
export function formatPostTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
