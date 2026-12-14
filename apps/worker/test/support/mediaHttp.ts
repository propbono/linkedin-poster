import { beforeEach, describe, expect, it } from 'vitest';
import type { Post } from '@linkedin-poster/render';
import { app } from '../../src/index';
import type { Env } from '../../src/env';
import { createSessionToken } from '../../src/auth';
import { resetLoginThrottle } from '../../src/loginThrottle';
import { makeEnv } from '../helpers';

/**
 * HTTP-level image rules: a post may carry at most one image, the image URL must
 * be absolute http(s), and the parse preview surfaces what will attach so the
 * composer can show it (nothing silently dropped).
 */

export const executionCtx = {} as ExecutionContext;

export function call(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  return app.fetch(new Request(`https://worker.test${path}`, init), env, executionCtx);
}

export function json(payload: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

export async function authed(env: Env, path: string, payload: unknown): Promise<Response> {
  const { token } = await createSessionToken(env.AUTH_SECRET as string, 3600);
  return call(env, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

/** Captures the `INSERT INTO posts` bindings so tests can assert the stored image_url. */
export function capturePostsDB() {
  const inserted: { sql: string; bindings: unknown[] }[] = [];
  const db = {
    inserted,
    prepare(sql: string) {
      let bindings: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bindings = values;
          return statement;
        },
        async run() {
          if (/INSERT INTO posts/iu.test(sql)) inserted.push({ sql, bindings });
          return { success: true, meta: {}, results: [] };
        },
        async all() {
          return { success: true, meta: {}, results: [] };
        },
        async first() {
          return null;
        },
      };
      return statement;
    },
  };
  return db as unknown as D1Database & { inserted: typeof inserted };
}

beforeEach(() => {
  resetLoginThrottle();
});
