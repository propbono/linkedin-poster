import { Hono } from 'hono';
import type { UserSettings } from '@linkedin-poster/render';
import type { Env } from '../env';
import { Repo } from '../db';

export const settingsRoutes = new Hono<{ Bindings: Env }>();

// ---------- settings ----------

settingsRoutes.get('/api/settings', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  return c.json(await repo.getSettings());
});

settingsRoutes.put('/api/settings', async (c) => {
  const repo = new Repo(c.env.DB);
  await repo.init();
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON body' }, 400);

  const current = await repo.getSettings();
  const next: UserSettings = { ...current };

  if (body['timezone'] !== undefined) {
    if (typeof body['timezone'] !== 'string') return c.json({ error: 'timezone must be a string' }, 400);
    next.timezone = body['timezone'];
  }
  if (body['preferred_time_slots'] !== undefined) {
    if (!Array.isArray(body['preferred_time_slots'])) return c.json({ error: 'preferred_time_slots must be an array' }, 400);
    for (const slot of body['preferred_time_slots']) {
      if (typeof slot !== 'string' || !/^\d{2}:\d{2}$/.test(slot)) {
        return c.json({ error: `Invalid time slot: ${slot} (expected "HH:mm")` }, 400);
      }
    }
    next.preferred_time_slots = body['preferred_time_slots'];
  }
  if (body['ai_provider'] !== undefined) {
    if (body['ai_provider'] !== 'deepseek' && body['ai_provider'] !== 'ollama') {
      return c.json({ error: 'ai_provider must be "deepseek" or "ollama"' }, 400);
    }
    next.ai_provider = body['ai_provider'];
  }
  if (body['ai_model'] !== undefined) {
    if (typeof body['ai_model'] !== 'string') return c.json({ error: 'ai_model must be a string' }, 400);
    next.ai_model = body['ai_model'];
  }

  await repo.setSetting('prefs', next);
  return c.json(next);
});
