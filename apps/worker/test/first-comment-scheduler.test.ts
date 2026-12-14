import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '@linkedin-poster/render';
import type { Env } from '../src/env';
import { app } from '../src/index';
import { encryptToken } from '../src/crypto';
import { runScheduler } from '../src/scheduler';
import { buildCommentPayload, buildCommentUrl, createComment } from '../src/linkedin';
import { createSessionToken } from '../src/auth';
import { createPostDB, makeEnv, type FakePostRow } from './helpers';
import {
  PERSON_URN,
  SHARE_URN,
  COMMENT_ID,
  NOW,
  calls,
  resetCalls,
  stubLinkedIn,
  shareCalls,
  commentCalls,
  postRow,
  postWithComment,
  schedulerEnv,
} from './support/firstComment';

// ---------------------------------------------------------------------------
// Scheduler: unchanged path
// ---------------------------------------------------------------------------

describe('scheduler without a first comment', () => {
  it('publishes exactly as before and never calls the comments endpoint', async () => {
    stubLinkedIn();
    const { env, db } = await schedulerEnv([postRow()]);

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({
      posted: 1,
      failed: 0,
      authNeeded: 0,
      skipped: 0,
      commentsPosted: 0,
      commentsFailed: 0,
    });
    expect(shareCalls()).toHaveLength(1);
    expect(commentCalls()).toHaveLength(0);

    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('POSTED');
    expect(row['linkedin_post_urn']).toBe(SHARE_URN);
    expect(row['first_comment_status']).toBeNull();
    expect(row['first_comment_error']).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Scheduler: first comment
// ---------------------------------------------------------------------------

describe('scheduler with a first comment', () => {
  it('posts the comment under the captured share URN with the rendered text', async () => {
    stubLinkedIn();
    const commentMarkdown = '# The link\n\nRead **[the post](https://example.com/a)**.';
    const { env, db } = await schedulerEnv([postWithComment(commentMarkdown)]);

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 1, commentsPosted: 1, commentsFailed: 0 });
    expect(shareCalls()).toHaveLength(1);
    expect(commentCalls()).toHaveLength(1);

    const [comment] = commentCalls();
    // The exact URN from the share response, percent-encoded in the path.
    expect(comment!.url).toBe(buildCommentUrl(SHARE_URN));
    expect(comment!.url).toContain('urn%3Ali%3Ashare%3A');
    expect(comment!.body).toEqual({
      actor: PERSON_URN,
      object: SHARE_URN,
      message: { text: renderMarkdown(commentMarkdown).text },
    });
    expect((comment!.body as { message: { text: string } }).message.text).toBe(
      // The renderer is lossy on purpose: link text is dropped, the URL stays.
      'The link\n\nRead https://example.com/a.',
    );

    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('POSTED');
    expect(row['linkedin_post_urn']).toBe(SHARE_URN);
    expect(row['first_comment_status']).toBe('POSTED');
    expect(row['first_comment_error']).toBeNull();
    expect(row['first_comment_id']).toBe(COMMENT_ID);
    expect(row['first_comment_posted_at']).toBe(NOW.toISOString());
  });

  it('publishes the comment for a link-in-comment post with no link card', async () => {
    stubLinkedIn();
    const commentMarkdown = 'Full details: https://example.com/launch';
    const { env } = await schedulerEnv([
      postWithComment(commentMarkdown, { rendered_text: 'Launch day', has_link_card: 0, link_url: null }),
    ]);

    await runScheduler(env, NOW);

    expect(shareCalls()).toHaveLength(1);
    expect(commentCalls()).toHaveLength(1);
    expect((commentCalls()[0]!.body as { message: { text: string } }).message.text).toBe(
      'Full details: https://example.com/launch',
    );
  });
});

// ---------------------------------------------------------------------------
// Failure isolation — the critical requirement
// ---------------------------------------------------------------------------

describe('comment failure after a successful publish', () => {
  it('keeps the post POSTED and records the comment error separately', async () => {
    stubLinkedIn({
      comment: () => new Response('{"message":"Comment create throttled"}', { status: 429 }),
    });
    const { env, db } = await schedulerEnv([postWithComment('https://example.com/a')]);

    const result = await runScheduler(env, NOW);

    expect(result.posted).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.authNeeded).toBe(0);
    expect(result.commentsPosted).toBe(0);
    expect(result.commentsFailed).toBe(1);

    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('POSTED');
    expect(row['posted_at']).toBe(NOW.toISOString());
    expect(row['error_log']).toBeNull();
    expect(row['first_comment_status']).toBe('FAILED');
    expect(row['first_comment_error']).toContain('LinkedIn comment failed (429)');
    expect(row['first_comment_id']).toBeNull();

    // Exactly one share for the whole run: the comment never republished it.
    expect(shareCalls()).toHaveLength(1);
  });

  it('treats a comment 401 as a comment error, not a post auth failure', async () => {
    stubLinkedIn({ comment: () => new Response('{"message":"revoked"}', { status: 401 }) });
    const { env, db } = await schedulerEnv([postWithComment('https://example.com/a')]);

    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 1, failed: 0, authNeeded: 0, commentsFailed: 1 });
    const row = db.posts.get('post-1')!;
    expect(row['status']).toBe('POSTED');
    expect(row['first_comment_status']).toBe('FAILED');
  });

  it('never re-publishes on a later run after a failed comment', async () => {
    stubLinkedIn({ comment: () => new Response('boom', { status: 500 }) });
    const { env, db } = await schedulerEnv([postWithComment('https://example.com/a')]);

    await runScheduler(env, NOW);
    resetCalls();
    const second = await runScheduler(env, new Date('2026-12-01T10:15:00Z'));

    expect(second).toMatchObject({ posted: 0, failed: 0, skipped: 0, commentsPosted: 0 });
    expect(calls).toHaveLength(0); // no due posts, so no LinkedIn call at all
    expect(db.posts.get('post-1')!['status']).toBe('POSTED');
  });

  it('keeps publishing the rest of the queue when one comment fails', async () => {
    stubLinkedIn({ comment: () => new Response('boom', { status: 500 }) });
    const { env, db } = await schedulerEnv([
      postWithComment('https://example.com/a', { id: 'post-1' }),
      postRow({ id: 'post-2', scheduled_at: '2026-12-01T09:30:00Z' }),
    ]);

    // The stub above always fails comments; the second post has none.
    const result = await runScheduler(env, NOW);

    expect(result).toMatchObject({ posted: 2, commentsFailed: 1, failed: 0 });
    expect(db.posts.get('post-2')!['status']).toBe('POSTED');
  });
});

// ---------------------------------------------------------------------------
// Rendering parity (preview == payload)
// ---------------------------------------------------------------------------

describe('first-comment rendering', () => {
  const samples = [
    '# Heading',
    '**bold** and _italic_ and ~~strike~~',
    '- one\n- two',
    'Read [docs](https://example.com/docs) now #tag @Name',
    '> quoted line',
    '`inline code` and a bare https://example.com/bare',
  ];

  it.each(samples)('matches the body renderer for %j', async (commentMarkdown) => {
    stubLinkedIn();
    const { env } = await schedulerEnv([
      postWithComment(commentMarkdown, { markdown: commentMarkdown, rendered_text: renderMarkdown(commentMarkdown).text }),
    ]);

    await runScheduler(env, NOW);

    const body = (shareCalls()[0]!.body as { specificContent: Record<string, { shareCommentary: { text: string } }> })
      .specificContent['com.linkedin.ugc.ShareContent']!.shareCommentary.text;
    const comment = (commentCalls()[0]!.body as { message: { text: string } }).message.text;
    // Same renderer, so a comment and a post of the same Markdown are identical.
    expect(comment).toBe(renderMarkdown(commentMarkdown).text);
    expect(comment).toBe(body);
  });
});
