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

export interface LoginAttemptRow {
  ip: string;
  window_start: number;
  failures: number;
}

/**
 * In-memory D1 stand-in that also keeps a real `login_attempts` table, so the
 * durable login throttle can be exercised without workerd. It models exactly the
 * statements `src/loginThrottle.ts` issues (see `RECORD_FAILURE_SQL` there for
 * the `?` order of the upsert); every other statement is a successful no-op and
 * reads that are not `COUNT(*)` return no rows.
 */
export function createMemoryDB(): D1Database & { loginAttempts: Map<string, LoginAttemptRow> } {
  const loginAttempts = new Map<string, LoginAttemptRow>();
  const ok = { success: true, meta: {}, results: [] };

  const db = {
    loginAttempts,
    prepare(sql: string) {
      const bindings: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bindings.push(...values);
          return statement;
        },
        async run() {
          if (/INSERT INTO login_attempts/iu.test(sql)) {
            // bind order: ip, now (window_start), cutoff, cutoff, now
            const ip = String(bindings[0]);
            const windowStart = Number(bindings[1]);
            const cutoff = Number(bindings[2]);
            const existing = loginAttempts.get(ip);
            if (!existing || existing.window_start <= cutoff) {
              loginAttempts.set(ip, { ip, window_start: windowStart, failures: 1 });
            } else {
              existing.failures += 1;
            }
            return ok;
          }
          if (/DELETE FROM login_attempts WHERE ip = \?/iu.test(sql)) {
            loginAttempts.delete(String(bindings[0]));
            return ok;
          }
          if (/DELETE FROM login_attempts WHERE window_start <= \?/iu.test(sql)) {
            const cutoff = Number(bindings[0]);
            for (const [ip, row] of loginAttempts) {
              if (row.window_start <= cutoff) loginAttempts.delete(ip);
            }
            return ok;
          }
          // CREATE TABLE / CREATE INDEX / posts / settings / oauth_states.
          return ok;
        },
        async all() {
          return ok;
        },
        async first() {
          if (/SELECT window_start, failures FROM login_attempts WHERE ip = \?/iu.test(sql)) {
            const row = loginAttempts.get(String(bindings[0]));
            return row ? { window_start: row.window_start, failures: row.failures } : null;
          }
          return /\bCOUNT\(\*\)/u.test(sql) ? { c: 0 } : null;
        },
      };
      return statement;
    },
  };
  return db as unknown as D1Database & { loginAttempts: Map<string, LoginAttemptRow> };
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
