import { describe, expect, it } from 'vitest';
import { app } from '../src/index';
import type { Env } from '../src/env';
import { makeEnv } from './helpers';

/**
 * Regression coverage for GHSA-h7mg-cq63-vhpq (hono < 4.13.16): RegExpRouter
 * skipped wildcard middleware for paths containing encoded line terminators, so
 * the auth gate (`app.use('*', authGate)`) never ran and the request fell
 * through to the 404 handler. The signature of the advisory was a 404 *without*
 * the gate; the gate must now run and answer 401.
 */

const executionCtx = {} as ExecutionContext;

function call(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  return app.fetch(new Request(`https://worker.test${path}`, init), env, executionCtx);
}

/** Paths with an encoded line/paragraph separator, in the path or a param. */
const ENCODED_TERMINATOR_PATHS: ReadonlyArray<readonly [string, string, RequestInit?]> = [
  ['GET', '/api/posts%0A'],
  ['GET', '/api/posts/x%0D'],
  ['GET', '/api/stats%0A'],
  ['GET', '/api/settings%0D%0A'],
  ['POST', '/api/posts%0A', { method: 'POST', body: '{}' }],
  ['PATCH', '/api/posts/x%0A', { method: 'PATCH', body: '{}' }],
  ['DELETE', '/api/posts/x%0D', { method: 'DELETE' }],
  ['GET', '/api/posts%0D%0A'],
  ['POST', '/api/agent/posts%0A', { method: 'POST', body: '{}' }],
];

describe('encoded line terminators in the path', () => {
  it('still run the auth gate (401, never 404)', async () => {
    const env = makeEnv();
    for (const [method, path, init] of ENCODED_TERMINATOR_PATHS) {
      const res = await call(env, path, { ...init, method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });
});
