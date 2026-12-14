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
  stubLinkedIn,
  commentCalls,
} from './support/firstComment';

describe('buildCommentUrl', () => {
  it('percent-encodes the post URN in the socialActions path', () => {
    expect(buildCommentUrl('urn:li:share:123')).toBe(
      'https://api.linkedin.com/v2/socialActions/urn%3Ali%3Ashare%3A123/comments',
    );
  });
});

describe('buildCommentPayload', () => {
  it('sends the member actor, the commented post and the text', () => {
    expect(buildCommentPayload(PERSON_URN, SHARE_URN, 'hello')).toEqual({
      actor: PERSON_URN,
      object: SHARE_URN,
      message: { text: 'hello' },
    });
  });
});

describe('createComment', () => {
  it('returns the id from the x-restli-id response header', async () => {
    stubLinkedIn({ comment: () => new Response('', { status: 201, headers: { 'x-restli-id': COMMENT_ID } }) });
    await expect(createComment('token', PERSON_URN, SHARE_URN, 'hi')).resolves.toEqual({ id: COMMENT_ID });
    expect(commentCalls()[0]!.headers['X-Restli-Protocol-Version']).toBe('2.0.0');
  });

  it('surfaces the HTTP status on failure', async () => {
    stubLinkedIn({ comment: () => new Response('{"message":"nope"}', { status: 500 }) });
    await expect(createComment('token', PERSON_URN, SHARE_URN, 'hi')).rejects.toMatchObject({
      status: 500,
    });
  });
});
