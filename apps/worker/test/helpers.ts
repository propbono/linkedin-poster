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
          // CREATE TABLE / CREATE INDEX / posts / settings.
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

/** Every column of the `posts` table the tests care about, plus room to grow. */
export type FakePostRow = Record<string, unknown> & { id: string };

function unquote(token: string): unknown {
  const t = token.trim();
  if (/^NULL$/i.test(t)) return null;
  if (/^'(.*)'$/s.test(t)) return /^'(.*)'$/s.exec(t)![1]!;
  if (/^-?\d+$/.test(t)) return Number(t);
  return t;
}

/** Split a SQL fragment on commas that are not inside quotes. */
function splitSqlList(fragment: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuote = false;
  for (const ch of fragment) {
    if (ch === "'") inQuote = !inQuote;
    if (ch === ',' && !inQuote) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current);
  return parts.map((p) => p.trim());
}

/** Substitute `?` placeholders in a VALUES list, keeping literal tokens. */
function parseValues(fragment: string, binds: unknown[], start: number): { values: unknown[]; next: number } {
  const values: unknown[] = [];
  let b = start;
  for (const token of splitSqlList(fragment)) {
    if (token === '?') values.push(binds[b++]);
    else values.push(unquote(token));
  }
  return { values, next: b };
}

/**
 * In-memory D1 stand-in with a real `posts` table, `settings` store and
 * `oauth_states` table.
 *
 * Models exactly the statements `src/db/posts.ts` issues for the post lifecycle (the
 * claim/retry scheduler path plus create/read/update) and the OAuth state
 * handshake, so publishing, first-comment, retry and reconnect behaviour can be
 * tested without workerd. Anything else is a successful no-op.
 */
export function createPostDB(
  seed: FakePostRow[] = [],
  settings: Record<string, string> = {},
): D1Database & {
  posts: Map<string, FakePostRow>;
  settings: Map<string, string>;
  oauthStates: Map<string, string>;
} {
  const posts = new Map<string, FakePostRow>(seed.map((row) => [row.id, { ...row }]));
  const settingsMap = new Map<string, string>(Object.entries(settings));
  const oauthStates = new Map<string, string>();
  const ok = { success: true, meta: { changes: 0 }, results: [] as unknown[] };

  const selectRows = (sql: string, binds: unknown[]): FakePostRow[] => {
    let rows = [...posts.values()];
    if (/status = 'PENDING' OR \(status = 'POSTING' AND updated_at <= \?\)/i.test(sql)) {
      // The due-posts query: bind order is staleCutoff, nowISO, nowISO.
      const staleBefore = String(binds[0]);
      const nowISO = String(binds[1]);
      rows = rows.filter(
        (r) =>
          (r['status'] === 'PENDING' ||
            (r['status'] === 'POSTING' && String(r['updated_at'] ?? '') <= staleBefore)) &&
          String(r['scheduled_at']) <= nowISO &&
          (r['next_attempt_at'] == null || String(r['next_attempt_at']) <= nowISO),
      );
    } else {
      if (/WHERE status = \?/i.test(sql) && typeof binds[0] === 'string') {
        rows = rows.filter((r) => r['status'] === binds[0]);
      }
      if (/status\s*=\s*'PENDING'/i.test(sql)) rows = rows.filter((r) => r['status'] === 'PENDING');
      if (/status\s*=\s*'POSTED'/i.test(sql)) rows = rows.filter((r) => r['status'] === 'POSTED');
      if (/scheduled_at\s*<=\s*\?/i.test(sql)) {
        const cutoff = String(binds[binds.length - 1]);
        rows = rows.filter((r) => String(r['scheduled_at']) <= cutoff);
      }
    }
    if (/substr\(posted_at, 1, 10\) = \?/i.test(sql)) {
      const day = String(binds[0]);
      rows = rows.filter((r) => String(r['posted_at'] ?? '').slice(0, 10) === day);
    }
    if (/WHERE id = \?/i.test(sql)) {
      const id = String(binds[binds.length - 1]);
      rows = rows.filter((r) => r['id'] === id);
    }
    return rows.sort((a, b) => String(a['scheduled_at']).localeCompare(String(b['scheduled_at'])));
  };

  const applyUpdate = (sql: string, binds: unknown[]): number => {
    // Claim: UPDATE posts SET status = 'POSTING', updated_at = ?
    //   WHERE id = ? AND (status = 'PENDING' OR (status = 'POSTING' AND updated_at <= ?))
    if (/SET status = 'POSTING'/i.test(sql)) {
      const [nowISO, id, staleBefore] = binds as [string, string, string];
      const row = posts.get(String(id));
      if (!row) return 0;
      const claimable =
        row['status'] === 'PENDING' ||
        (row['status'] === 'POSTING' && String(row['updated_at'] ?? '') <= String(staleBefore));
      if (!claimable) return 0;
      row['status'] = 'POSTING';
      row['updated_at'] = nowISO;
      return 1;
    }
    const parts = /SET\s+([\s\S]*?)\s+WHERE\s+([\s\S]*)$/i.exec(sql);
    if (!parts) return 0;
    const updates: Record<string, unknown> = {};
    let b = 0;
    for (const assignment of splitSqlList(parts[1]!)) {
      const [column, rawValue] = assignment.split('=').map((s) => s.trim()) as [string, string];
      updates[column] = rawValue === '?' ? binds[b++] : unquote(rawValue);
    }
    const whereId = /id = \?/i.test(parts[2]!);
    const id = whereId ? String(binds[b++]) : null;
    const whereStatus = /status\s*=\s*'([^']*)'/i.exec(parts[2]!)?.[1];

    let changed = 0;
    for (const row of posts.values()) {
      if (id !== null && row['id'] !== id) continue;
      if (whereStatus !== undefined && row['status'] !== whereStatus) continue;
      Object.assign(row, updates);
      changed++;
    }
    return changed;
  };

  const db = {
    posts,
    settings: settingsMap,
    oauthStates,
    prepare(sql: string) {
      let binds: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          binds = values;
          return statement;
        },
        async run() {
          if (/INSERT INTO posts/i.test(sql)) {
            const columns = /INSERT INTO posts\s*\(([\s\S]*?)\)/i.exec(sql);
            const values = /VALUES\s*\(([\s\S]*?)\)/i.exec(sql);
            if (columns && values) {
              const { values: parsed } = parseValues(values[1]!, binds, 0);
              const cols = splitSqlList(columns[1]!).map((c) => c.replace(/\s+/g, ''));
              const row: FakePostRow = { id: '' };
              cols.forEach((col, i) => {
                row[col] = parsed[i];
              });
              posts.set(String(row['id']), row);
            }
            return { ...ok, meta: { changes: 1 } };
          }
          if (/UPDATE posts/i.test(sql)) {
            const changes = applyUpdate(sql, binds);
            return { ...ok, meta: { changes } };
          }
          if (/INSERT INTO settings/i.test(sql)) {
            settingsMap.set(String(binds[0]), String(binds[1]));
            return { ...ok, meta: { changes: 1 } };
          }
          if (/INSERT INTO oauth_states/i.test(sql)) {
            oauthStates.set(String(binds[0]), String(binds[2]));
            return { ...ok, meta: { changes: 1 } };
          }
          if (/DELETE FROM oauth_states WHERE state = \?/i.test(sql)) {
            oauthStates.delete(String(binds[0]));
            return { ...ok, meta: { changes: 1 } };
          }
          // CREATE TABLE / CREATE INDEX / ALTER TABLE / DELETE.
          return ok;
        },
        async all() {
          if (/FROM posts/i.test(sql)) return { ...ok, results: selectRows(sql, binds) };
          return ok;
        },
        async first() {
          if (/FROM settings/i.test(sql)) {
            const value = settingsMap.get(String(binds[0]));
            return value === undefined ? null : { value };
          }
          if (/FROM oauth_states WHERE state = \?/i.test(sql)) {
            const expires = oauthStates.get(String(binds[0]));
            return expires === undefined ? null : { expires_at: expires };
          }
          if (/FROM posts/i.test(sql)) {
            if (/COUNT\(\*\)/i.test(sql)) return { c: selectRows(sql, binds).length };
            return selectRows(sql, binds)[0] ?? null;
          }
          return /COUNT\(\*\)/i.test(sql) ? { c: 0 } : null;
        },
      };
      return statement;
    },
  };
  return db as unknown as D1Database & {
    posts: Map<string, FakePostRow>;
    settings: Map<string, string>;
    oauthStates: Map<string, string>;
  };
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
    TOKEN_ENCRYPTION_KEY: 'test-encryption-key-0123456789abcdef',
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
