import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '@linkedin-poster/render';
import type { Env } from '../../src/env';
import { app } from '../../src/index';
import { encryptToken } from '../../src/crypto';
import { runScheduler } from '../../src/scheduler';
import { buildCommentPayload, buildCommentUrl, createComment } from '../../src/linkedin';
import { createSessionToken } from '../../src/auth';
import { createPostDB, makeEnv, type FakePostRow } from '../helpers';

export const executionCtx = {} as ExecutionContext;

export const PERSON_URN = 'urn:li:person:abc123';
export const SHARE_URN = 'urn:li:share:7000000000000000000';
export const COMMENT_ID = '6643206422739898368';
export const NOW = new Date('2026-12-01T10:00:00Z');

export interface RecordedCall {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
}

export let calls: RecordedCall[] = [];

/** Clear the recorded LinkedIn calls (also done before each test). */
export function resetCalls(): void {
  calls = [];
}

export function shareResponse(urn = SHARE_URN): Response {
  return new Response(JSON.stringify({ id: urn }), {
    status: 201,
    headers: { 'x-restli-id': urn },
  });
}

export function commentResponse(id = COMMENT_ID): Response {
  return new Response(JSON.stringify({ id }), {
    status: 201,
    headers: { 'x-restli-id': id },
  });
}

/**
 * Stub the two LinkedIn calls the scheduler can make. Every call is recorded so
 * the tests can assert both the payload and that nothing extra fired (in
 * particular: never a second share).
 */
export function stubLinkedIn(overrides: { post?: () => Response; comment?: () => Response } = {}) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    if (url.includes('/v2/ugcPosts')) return (overrides.post ?? (() => shareResponse()))();
    if (url.includes('/comments')) return (overrides.comment ?? (() => commentResponse()))();
    throw new Error(`unexpected fetch: ${url}`);
  });
}

export const shareCalls = () => calls.filter((c) => c.url.includes('/v2/ugcPosts'));
export const commentCalls = () => calls.filter((c) => c.url.includes('/comments'));

export function postRow(overrides: Partial<FakePostRow> = {}): FakePostRow {
  return {
    id: 'post-1',
    markdown: '# Body',
    rendered_text: 'Body',
    char_count: 4,
    has_link_card: 0,
    link_url: null,
    author_urn: PERSON_URN,
    scheduled_at: '2026-12-01T09:00:00Z',
    status: 'PENDING',
    linkedin_post_id: null,
    linkedin_post_urn: null,
    error_log: null,
    posted_at: null,
    first_comment: null,
    first_comment_text: null,
    first_comment_status: null,
    first_comment_error: null,
    first_comment_id: null,
    first_comment_posted_at: null,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

/** A post queued with a first comment, using the renderer for both fields. */
export function postWithComment(commentMarkdown: string, overrides: Partial<FakePostRow> = {}) {
  return postRow({
    first_comment: commentMarkdown,
    first_comment_text: renderMarkdown(commentMarkdown).text,
    ...overrides,
  });
}

export async function schedulerEnv(rows: FakePostRow[]): Promise<{ env: Env; db: ReturnType<typeof createPostDB> }> {
  const env = makeEnv();
  const ciphertext = await encryptToken(env.TOKEN_ENCRYPTION_KEY, 'access-token-123');
  const db = createPostDB(rows, {
    auth: JSON.stringify({
      access_token_ciphertext: ciphertext,
      person_urn: PERSON_URN,
      token_expires_at: '2027-01-01T00:00:00Z',
    }),
  });
  return { env: makeEnv({ DB: db }), db };
}

beforeEach(() => {
  resetCalls();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// LinkedIn client
// ---------------------------------------------------------------------------
