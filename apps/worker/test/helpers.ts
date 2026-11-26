import type { Env } from '../src/env';

/**
 * Minimal in-memory stand-in for the D1 binding. Only the calls the HTTP layer
 * makes while answering an unauthenticated/probe request are modelled: schema
 * init, `SELECT COUNT(*)`, and reads that legitimately return no rows.
 */
export function createFakeDB(): D1Database {
  const fake = {
    prepare(sql: string) {
      const statement = {
        bind: () => statement,
        run: async () => ({ success: true, meta: {}, results: [] }),
        all: async () => ({ success: true, meta: {}, results: [] }),
        first: async () => (/\bCOUNT\(\*\)/.test(sql) ? { c: 0 } : null),
      };
      return statement;
    },
  };
  return fake as unknown as D1Database;
}

export interface TestEnvOverrides {
  [key: string]: unknown;
}

/** A fully gated production-ish env; override per test. */
export function makeEnv(overrides: TestEnvOverrides = {}): Env {
  return {
    DB: createFakeDB(),
    LINKEDIN_CLIENT_ID: 'test-client-id',
    LINKEDIN_CLIENT_SECRET: 'test-client-secret',
    LINKEDIN_REDIRECT_URI: 'https://worker.test/api/auth/callback',
    TOKEN_ENCRYPTION_KEY: 'test-encryption-key-0123456789',
    DEEPSEEK_API_KEY: '',
    APP_URL: 'https://linkedin-poster.pages.dev',
    DEFAULT_DAILY_CAP: '5',
    ENVIRONMENT: 'production',
    APP_PASSWORD: 'correct-horse-battery-staple',
    AUTH_SECRET: 'test-auth-secret-0123456789abcdef',
    AGENT_TOKEN: 'test-agent-token-0123456789',
    ...overrides,
  } as Env;
}
