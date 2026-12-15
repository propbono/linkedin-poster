import { Hono } from 'hono';
import type { Env } from '../env';
import { runScheduler } from '../scheduler';

export const debugRoutes = new Hono<{ Bindings: Env }>();

// ---------- dev-only debug ----------

debugRoutes.post('/api/debug/run-scheduler', async (c) => {
  // Explicit opt-in only: `ENVIRONMENT=dev` (the local `.dev.vars` value) is not enough,
  // so a misconfigured deploy cannot expose a route that publishes posts.
  if (c.env.ENABLE_DEBUG_SCHEDULER !== 'true') return c.json({ error: 'Not found' }, 404);
  const result = await runScheduler(c.env);
  return c.json(result);
});
