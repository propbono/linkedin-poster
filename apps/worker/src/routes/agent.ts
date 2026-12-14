import { Hono } from 'hono';
import type { Env } from '../env';
import { handleCreatePosts, handleUploadPosts } from './posts';

export const agentRoutes = new Hono<{ Bindings: Env }>();

// ---------- agent / CLI ----------
// The agent namespace is gated by AGENT_TOKEN in `gate.ts` — no per-route check.

agentRoutes.post('/api/agent/posts', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);
  return handleCreatePosts(c, body as Record<string, unknown>);
});

agentRoutes.post('/api/agent/posts/upload', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'Expected { content: "<markdown file contents>" }' }, 400);
  }
  return handleUploadPosts(c, body as Record<string, unknown>);
});
