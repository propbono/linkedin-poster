/**
 * The single auth gate for every non-public route.
 *
 * Three tiers:
 *   public  — `GET /health`, `GET /`, `POST /api/auth/login`,
 *             `GET /api/auth/login`, `GET /api/auth/callback`, CORS preflight.
 *   agent   — `/api/agent/*`: `Authorization: Bearer $AGENT_TOKEN`.
 *   session — everything else: `Authorization: Bearer <session token>` issued by
 *             `POST /api/auth/login` and verified against `AUTH_SECRET`.
 *
 * Fail closed: when the gate is not configured (`AUTH_SECRET` / `APP_PASSWORD`
 * missing) non-public routes error out instead of allowing access. The only
 * exception is `ENVIRONMENT=dev` with no `AUTH_SECRET`, so `pnpm dev` keeps
 * working without secrets. The bypass keys on `AUTH_SECRET` alone, so a config
 * with `AUTH_SECRET` set but `APP_PASSWORD` missing still fails closed; only a
 * missing `AUTH_SECRET` in dev opens the gate. Any other value of `ENVIRONMENT`
 * (including unset) is treated as production.
 */

import type { Context, Next } from 'hono';
import type { Env } from './env';
import { bearerToken, secretsMatch, verifySessionToken } from './auth';

export type GateTier = 'public' | 'agent' | 'session';

/** Routes reachable without any credential. Everything else is gated. */
const PUBLIC_ROUTES: ReadonlyArray<readonly [string, string]> = [
  ['GET', '/health'],
  ['GET', '/'],
  ['GET', '/api'],
  ['POST', '/api/auth/login'],
  ['GET', '/api/auth/login'],
  ['GET', '/api/auth/callback'],
];

function normalizePath(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/u, '') : path;
}

/** True when `method path` needs no credential. */
export function isPublicRoute(method: string, path: string): boolean {
  const normalizedMethod = method.toUpperCase();
  if (normalizedMethod === 'OPTIONS') return true; // CORS preflight, resolved by the CORS middleware
  const normalizedPath = normalizePath(path);
  return PUBLIC_ROUTES.some(
    ([publicMethod, publicPath]) => publicMethod === normalizedMethod && publicPath === normalizedPath,
  );
}

/** True for the CLI / external-agent namespace. */
export function isAgentRoute(path: string): boolean {
  const normalizedPath = normalizePath(path);
  return normalizedPath === '/api/agent' || normalizedPath.startsWith('/api/agent/');
}

/** The gate is only "configured" when both a password and a signing secret exist. */
export function isAuthConfigured(env: Env): boolean {
  return Boolean(env.APP_PASSWORD && env.AUTH_SECRET);
}

/** The documented local-dev exception: no gate when `AUTH_SECRET` is unset. */
export function isDevBypass(env: Env): boolean {
  return env.ENVIRONMENT === 'dev' && !env.AUTH_SECRET;
}

/** Classify a request so tests can assert the policy directly. */
export function gateTier(method: string, path: string): GateTier {
  if (isPublicRoute(method, path)) return 'public';
  return isAgentRoute(path) ? 'agent' : 'session';
}

const unauthorized = (c: Context<{ Bindings: Env }>) =>
  c.json({ error: 'unauthorized' }, 401);

/**
 * Middleware mounted on `*`. Also serves as the last line of defence: any route
 * added later is gated by default (session tier) unless it is explicitly listed
 * as public.
 */
export async function authGate(c: Context<{ Bindings: Env }>, next: Next): Promise<Response | void> {
  const env = c.env;
  const method = c.req.method;
  const path = c.req.path;

  if (isPublicRoute(method, path)) return next();

  if (isAgentRoute(path)) {
    if (env.AGENT_TOKEN) {
      const provided = bearerToken(c.req.header('Authorization'));
      if (!(await secretsMatch(env.AGENT_TOKEN, provided))) {
        return c.json({ error: 'Unauthorized (missing or invalid AGENT_TOKEN)' }, 401);
      }
      return next();
    }
    // No AGENT_TOKEN configured: reject rather than leave the agent route open.
    if (isDevBypass(env)) return next();
    return unauthorized(c);
  }

  if (!isAuthConfigured(env)) {
    if (isDevBypass(env)) return next();
    return c.json(
      {
        error: 'auth_not_configured',
        message: 'The app is gated but APP_PASSWORD and AUTH_SECRET are not set on this worker.',
      },
      503,
    );
  }

  const provided = bearerToken(c.req.header('Authorization'));
  const session = provided ? await verifySessionToken(env.AUTH_SECRET as string, provided) : null;
  if (!session) return unauthorized(c);

  return next();
}
