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
 * exception is a **local-only dev bypass**, which requires *all four* of
 * `ENVIRONMENT=dev`, `AUTH_SECRET` unset, a local `APP_URL` origin **and** a
 * local request hostname (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`) —
 * so `pnpm dev` works without secrets while a deployed worker can never open
 * itself up, not even if `ENVIRONMENT=dev` ships to production by accident
 * (the committed `wrangler.toml` value is `"production"`; `pnpm dev` overrides
 * it to `dev` via `.dev.vars`). The local `APP_URL` check is the
 * non-client-forgeable signal: the request hostname comes from the
 * client-supplied `Host` header and can be spoofed, whereas `APP_URL` is the
 * worker's own config. The bypass still keys on `AUTH_SECRET` alone, so a
 * config with `AUTH_SECRET` set but `APP_PASSWORD` missing fails closed; only
 * a missing `AUTH_SECRET` in dev on a local host opens the gate. Any other
 * value of `ENVIRONMENT` (including unset) is treated as production.
 */

import type { Context, Next } from 'hono';
import type { Env } from './env';
import { bearerToken, secretsMatch, verifySessionToken } from './auth';

export type GateTier = 'public' | 'agent' | 'session';

/** Routes reachable without any credential. Everything else is gated. */
const PUBLIC_ROUTES: ReadonlyArray<readonly [string, string]> = [
  ['GET', '/health'],
  ['GET', '/'],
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

/**
 * Hostnames that mean "the request came from this machine". `URL` renders the
 * IPv6 loopback as `[::1]`; the bare form is accepted for direct callers.
 */
const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** True for `localhost`, `*.localhost`, `127.0.0.1` and `::1`. */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LOCAL_HOSTNAMES.has(host) || host.endsWith('.localhost');
}

/** True when the worker's own `APP_URL` origin is local (not client-supplied). */
export function isLocalAppUrl(env: Env): boolean {
  if (!env.APP_URL) return false;
  let hostname: string;
  try {
    hostname = new URL(env.APP_URL).hostname;
  } catch {
    return false;
  }
  return isLocalHostname(hostname);
}

/**
 * The documented local-dev exception: `ENVIRONMENT=dev` **and** no `AUTH_SECRET`
 * **and** a local `APP_URL` origin **and** a local request hostname. All four
 * must hold, so a deployed worker whose `ENVIRONMENT` is accidentally `dev`
 * fails closed for every public hostname instead of opening the gate.
 * `APP_URL` is the authoritative check because the
 * request hostname is client-forgeable (a spoofed `Host` header).
 */
export function isDevBypass(env: Env, requestUrl: string | URL): boolean {
  if (env.ENVIRONMENT !== 'dev') return false;
  if (env.AUTH_SECRET) return false;
  if (!isLocalAppUrl(env)) return false;
  let hostname: string;
  try {
    hostname = typeof requestUrl === 'string' ? new URL(requestUrl).hostname : requestUrl.hostname;
  } catch {
    return false;
  }
  return isLocalHostname(hostname);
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
  const bypass = () => isDevBypass(env, c.req.url);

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
    if (bypass()) return next();
    return unauthorized(c);
  }

  if (!isAuthConfigured(env)) {
    if (bypass()) return next();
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
