# LinkedIn Poster

Personal LinkedIn post automation for a single user, at $0. Write posts in
Markdown, schedule them far ahead, and let a free Cloudflare Workers cron
publish them automatically — with a local AI assistant to draft and edit.

## Monorepo layout

| Package | What | Stack |
|---|---|---|
| `apps/web` | Composer + dashboard UI | React, Vite, TypeScript, TanStack Router, TanStack Query (Cloudflare Pages) |
| `apps/worker` | API + scheduler + OAuth + AI | Hono, TypeScript (Cloudflare Workers, D1, Cron Trigger) |
| `packages/render` | Markdown → LinkedIn plain-text renderer + shared types | TypeScript |
| `apps/cli` | Terminal/agent CLI | Node (no deps) |

## Task runner & CI

Builds are orchestrated by **Turborepo** (`turbo.json`). The workspace has one
real dependency edge — `apps/worker` and `apps/web` both import
`@linkedin-poster/render` — so the task graph makes it explicit instead of
relying on script order:

| Task | Graph |
|---|---|
| `build` | `packages/render` → `dist/`, then `apps/worker` (typecheck-only) + `apps/web` (vite) |
| `typecheck` | all 4 packages, each after `^build` of its workspace deps |
| `test` | `render` + `worker` + `web` vitest suites, after `^build` |
| `dev` | not turbo-driven — see below |

```bash
pnpm build            # turbo run build
pnpm typecheck        # turbo run typecheck
pnpm test             # turbo run test
```

Run a single package's task:

```bash
pnpm --filter @linkedin-poster/render build      # pnpm: that package only
pnpm exec turbo run build --filter=@linkedin-poster/web   # turbo: package + deps
```

Results are cached locally in `.turbo/`, so re-running an unchanged task is
instant (`>>> FULL TURBO`). `dev` stays a plain pnpm script on purpose: turbo
would start `wrangler dev` / `vite dev` before `packages/render/dist` exists, so
the script builds `packages/render` first and then runs the three watchers in
parallel (today's behaviour, unchanged).

`deploy` (`apps/worker` → `wrangler deploy`) is deliberately **not** a turbo
task — `turbo run deploy` fails with "Could not find task", so no pipeline can
accidentally deploy. Deploys stay manual (see below).

### CI

`.github/workflows/ci.yml` runs on every PR and every push to `main`:
checkout → pnpm 10.7.1 (`pnpm/action-setup`) → Node 22 with pnpm store cache →
`pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm test` → `pnpm build`,
with `.turbo` restored from `actions/cache` keyed on `pnpm-lock.yaml`. Superseded
runs on the same ref are cancelled. No secrets, no deploy step.

## Local development

Prereqs: Node 20+, pnpm 10. No Cloudflare account needed for local dev.

```bash
pnpm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # fill in secrets as needed
pnpm dev
```

- Worker: http://localhost:8787 (API, `/health`)
- Web:   http://localhost:5173 (proxies `/api` and `/health` to the worker)

Local dev runs with the auth gate **off** while `ENVIRONMENT=dev` and no
`AUTH_SECRET` is set in `.dev.vars`: the login screen accepts any non-empty
password and hands the SPA a `dev-bypass` token. To exercise real login locally,
set both `APP_PASSWORD` and `AUTH_SECRET` (see “Authentication & access control”).

The worker also exposes a dev-only manual scheduler trigger at
`POST http://localhost:8787/api/debug/run-scheduler` (instead of waiting for
the 15-min cron). It sits behind the session gate like everything else.

### Quick API smoke test

```bash
curl http://localhost:8787/health

# Everything below needs a credential; get a session token with the operator password
export TOKEN=$(curl -s -X POST http://localhost:8787/api/auth/login \
  -H 'Content-Type: application/json' \
  -d "{\"password\":\"$APP_PASSWORD\"}" | jq -r .token)

curl -H "Authorization: Bearer $TOKEN" http://localhost:8787/api/stats
curl -X POST http://localhost:8787/api/posts \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"posts":[{"markdown":"# Hello\n\n- one\n- two","scheduled_at":"2026-12-01T10:00:00Z"}]}'
```

### CLI

```bash
# Log in once with the operator password and print a session token
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 login --password "$APP_PASSWORD"

# Or let the CLI log in for you (env: LINKEDIN_POSTER_PASSWORD)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" status
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" parse posts.md
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" add posts.md --at "2026-12-01T09:00:00Z"

# Agents/CLIs can post with AGENT_TOKEN instead (it only authorises /api/agent/*)
AGENT_TOKEN=… node apps/cli/linkedin-posts.mjs --base http://localhost:8787 add posts.md
```

`--token` / `LINKEDIN_POSTER_TOKEN` accepts an existing session token. `AGENT_TOKEN`
covers only the agent routes, so it is enough for `add` but not for
`status`/`list`/`parse`/`remove` (those need the operator password or a session token).

One file can hold many posts separated by `---`; each may carry per-post YAML
frontmatter with `scheduled_at`.

## Markdown → LinkedIn rendering

LinkedIn post bodies are plain text (no bold/italics/headings). The renderer in
`packages/render` converts Markdown lossily to the exact string that gets
posted:

- `# Heading` → heading text on its own line
- `**bold**` / `_italic_` → literal text, markers stripped
- `- item` → `• item` · `1. item` → `1. item`
- `[text](url)` → the URL as plain text (a single URL becomes a link card)
- `#tag` / `@Name` → verbatim (hashtags / mentions)
- 3,000-character limit enforced at upload

The UI preview uses the same `packages/render` code as the worker, so the
preview is byte-for-byte what LinkedIn receives.

## Configuration & secrets

| Where | Values |
|---|---|
| `apps/worker/wrangler.toml` `[vars]` | `APP_URL`, `LINKEDIN_REDIRECT_URI`, `DEFAULT_DAILY_CAP`, `ENVIRONMENT`, `SESSION_TTL_SECONDS` (optional) |
| Worker secrets (`.dev.vars` locally, `wrangler secret put` in prod) | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY`, `DEEPSEEK_API_KEY`, **`APP_PASSWORD`**, **`AUTH_SECRET`**, `AGENT_TOKEN` |

**Token storage note:** Cloudflare Worker secrets cannot be written at runtime,
so the 60-day LinkedIn access token (which changes on every re-auth) is stored
**encrypted (AES-GCM) in D1**, with the key held in the `TOKEN_ENCRYPTION_KEY`
Worker secret. See `apps/worker/src/crypto.ts`.

## Authentication & access control

The app is single-operator (no accounts, roles or sessions table) and **fails
closed**. Gate implementation: `apps/worker/src/gate.ts` + `apps/worker/src/auth.ts`.

| Credential | Who | Used for |
|---|---|---|
| `APP_PASSWORD` | browser operator | `POST /api/auth/login` → session token |
| `AGENT_TOKEN` | CLI / external agents | `Authorization: Bearer $AGENT_TOKEN` on `/api/agent/*` |
| `AUTH_SECRET` | worker | HMAC key that signs and verifies session tokens |

**Public (no credential):** `GET /health`, `GET /`, `POST /api/auth/login`
(password → token), `GET /api/auth/login` (LinkedIn OAuth start),
`GET /api/auth/callback` (OAuth callback; its `state` check is unchanged), and
CORS preflight. **Everything else** under `/api/*` needs a credential — a
session token, or `AGENT_TOKEN` on `/api/agent/*`.

- **Session tokens** are stateless: `base64url(payload).base64url(HMAC-SHA256)`
  over `{ sub: "owner", iat, exp }`. Default TTL 30 days, override with
  `SESSION_TTL_SECONDS`. Signature, payload and `exp` are verified with
  constant-time comparison; expired/tampered tokens → `401 { "error": "unauthorized" }`.
- **Password check** compares equal-length SHA-256 digests in constant time, so a
  wrong-length guess costs the same as a wrong value. Failures are generic
  (`Invalid credentials`) and never distinguish the two.
- **`GET /api/auth/status` is gated** (it exposes the owner's LinkedIn name and
  URN). The SPA treats its 401 as "not signed in" and shows the login screen.
  `GET /api/auth/login` stays public because the SPA reaches it by plain
  navigation, which cannot carry an `Authorization` header.
- **Brute-force protection:** per-isolate in-memory limiter keyed by
  `cf-connecting-ip` — 5 failures / 15 min → `429` with `Retry-After`. Isolates
  are ephemeral and not shared, so add a Cloudflare **WAF rate-limiting rule on
  `POST /api/auth/login`** as the durable second layer when deploying.
- **CORS:** only the `APP_URL` origin plus `http://localhost:5173` and
  `http://127.0.0.1:5173`; `Authorization` and `Content-Type` are allowed.
  Arbitrary origins are never reflected.
- **Fail closed:** when `APP_PASSWORD` or `AUTH_SECRET` is missing, gated routes
  answer `503 { "error": "auth_not_configured" }` and password login is refused.
  **Dev exception:** with `ENVIRONMENT=dev` and `AUTH_SECRET` unset the gate is
  off, so `pnpm dev` works without secrets. Anything other than `ENVIRONMENT=dev`
  (including unset) is treated as production. Set both secrets, or neither.
- The web app keeps the session token in `localStorage`, sends it as
  `Authorization: Bearer`, and clears it on any 401 or on **Sign out**.
  `APP_PASSWORD` and `AUTH_SECRET` are never shipped to the browser.

## LinkedIn setup (once, before real posting)

1. Create an app in the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps).
2. Under **Products**, add **Share on LinkedIn** (`w_member_social`).
3. Register the redirect URI to match `LINKEDIN_REDIRECT_URI`
   (e.g. `http://localhost:8787/api/auth/callback` in dev).
4. Put the client id/secret in `.dev.vars` (dev) or Worker secrets (prod).

Access tokens last **60 days** and do not silently refresh for self-serve apps,
so the app shows a "Reconnect LinkedIn" banner when expiry is near.

## Deploying (follow-up)

Local dev is the v1 deliverable. To go live later:

```bash
# Worker (creates D1 + cron + secrets)
cd apps/worker
wrangler d1 create linkedin-poster-db        # put the returned id in wrangler.toml
wrangler secret put LINKEDIN_CLIENT_ID
wrangler secret put LINKEDIN_CLIENT_SECRET
wrangler secret put TOKEN_ENCRYPTION_KEY
wrangler secret put DEEPSEEK_API_KEY
wrangler secret put APP_PASSWORD             # long random operator password (browser login)
wrangler secret put AUTH_SECRET              # long random HMAC key (session token signing)
wrangler secret put AGENT_TOKEN              # bearer token for CLI / agents
wrangler deploy

# Web (Pages)
cd apps/web
VITE_API_URL=https://linkedin-poster-worker.<account>.workers.dev pnpm build
wrangler pages deploy dist
```

Before the first public deploy:

1. Set `ENVIRONMENT = "production"` in `apps/worker/wrangler.toml` (and
   `APP_URL` to the Pages origin — it is also the CORS allowlist) so a missing
   secret returns `503` instead of falling back to the dev bypass.
2. Generate long random values, e.g. `openssl rand -base64 48` for
   `APP_PASSWORD`, `AUTH_SECRET` and `AGENT_TOKEN`.
3. Add a Cloudflare **WAF rate-limit rule** on `POST /api/auth/login`
   (e.g. 10 requests / minute / IP). The in-worker limiter is per isolate and
   therefore only a best-effort first layer.

## Commands

```bash
pnpm build       # turbo run build            (render → worker typecheck + web build)
pnpm typecheck   # turbo run typecheck        (all packages)
pnpm test        # turbo run test             (render + worker + web tests)
pnpm dev         # render watch + wrangler dev + vite dev
```
