import { Hono } from 'hono';
import type { AIAction, AIRequest } from '@linkedin-poster/render';
import type { Env } from '../env';
import { Repo } from '../db';
import { runAI, resolveProvider } from '../ai';

export const aiRoutes = new Hono<{ Bindings: Env }>();

const AI_ACTIONS: AIAction[] = ['draft', 'rewrite', 'shorten', 'tone', 'hook'];


aiRoutes.post('/api/ai', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);
  const action = body['action'];
  if (!AI_ACTIONS.includes(action as AIAction)) {
    return c.json({ error: `action must be one of: ${AI_ACTIONS.join(', ')}` }, 400);
  }

  const repo = new Repo(c.env.DB);
  await repo.init();
  const settings = await repo.getSettings();
  const provider = body['provider'] === 'ollama' ? 'ollama' : settings.ai_provider;
  const cfg = resolveProvider(provider, settings.ai_model, c.env.DEEPSEEK_API_KEY);

  const req: AIRequest = {
    action: action as AIAction,
    markdown: typeof body['markdown'] === 'string' ? body['markdown'] : undefined,
    notes: typeof body['notes'] === 'string' ? body['notes'] : undefined,
    tone: typeof body['tone'] === 'string' ? body['tone'] : undefined,
    provider,
  };

  try {
    const result = await runAI(req, cfg);
    return c.json(result);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});
