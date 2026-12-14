import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from './env';
import { runScheduler } from './scheduler';
import { authGate } from './gate';
import { authRoutes } from './routes/auth';
import { postsRoutes } from './routes/posts';
import { settingsRoutes } from './routes/settings';
import { aiRoutes } from './routes/ai';
import { agentRoutes } from './routes/agent';
import { debugRoutes } from './routes/debug';

const app = new Hono<{ Bindings: Env }>();

/**
 * Explicit CORS allowlist: the deployed Pages origin (`APP_URL`) plus the local
 * Vite dev servers. Arbitrary origins are never reflected.
 */
export function allowedOrigins(env: Pick<Env, 'APP_URL'>): string[] {
  const origins = new Set<string>(['http://localhost:5173', 'http://127.0.0.1:5173']);
  if (env.APP_URL) {
    try {
      origins.add(new URL(env.APP_URL).origin);
    } catch {
      // Ignore a malformed APP_URL rather than widening the allowlist.
    }
  }
  return [...origins];
}

app.use('*', async (c, next) => {
  const allowlist = allowedOrigins(c.env);
  return cors({
    origin: (origin) => (allowlist.includes(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  })(c, next);
});

// Auth gate for everything that is not explicitly public (see `gate.ts`).
app.use('*', authGate);

// ---------- health ----------

app.get('/health', (c) =>
  c.json({ ok: true, name: 'linkedin-poster-worker', now: new Date().toISOString() }),
);

app.get('/', (c) => c.json({ ok: true, endpoints: ['/health', '/api/auth', '/api/posts', '/api/settings', '/api/ai'] }));

// ---------- feature routes ----------
// Every route module registers its full paths on its own sub-app; mounting them
// at `/` keeps the paths and their registration order identical to the original
// single-file app.

app.route('/', authRoutes);
app.route('/', postsRoutes);
app.route('/', settingsRoutes);
app.route('/', aiRoutes);
app.route('/', agentRoutes);
app.route('/', debugRoutes);

// ---------- exports ----------

/** Exported for tests; the default export is what the Worker runtime uses. */
export { app };

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduler(env));
  },
};
