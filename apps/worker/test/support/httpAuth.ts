import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../src/index';
import type { Env } from '../../src/env';
import { createSessionToken, verifySessionToken } from '../../src/auth';
import { resetLoginThrottle } from '../../src/loginThrottle';
import { makeEnv } from '../helpers';

export const executionCtx = {} as ExecutionContext;

export function call(env: Env, path: string, init: RequestInit = {}, origin = 'https://worker.test'): Promise<Response> {
  return app.fetch(new Request(`${origin}${path}`, init), env, executionCtx);
}

export function json(payload: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

export async function sessionToken(env: Env): Promise<string> {
  const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
  return token;
}

/** Routes that were completely open before the gate existed. */
export const PROTECTED_ROUTES: ReadonlyArray<readonly [string, string]> = [
  ['GET', '/api/auth/status'],
  ['POST', '/api/auth/disconnect'],
  ['GET', '/api/posts'],
  ['GET', '/api/posts/some-id'],
  ['POST', '/api/posts'],
  ['POST', '/api/posts/parse'],
  ['POST', '/api/posts/upload'],
  ['PATCH', '/api/posts/some-id'],
  ['DELETE', '/api/posts/some-id'],
  ['GET', '/api/stats'],
  ['GET', '/api/settings'],
  ['PUT', '/api/settings'],
  ['POST', '/api/ai'],
];

beforeEach(() => {
  resetLoginThrottle();
});
