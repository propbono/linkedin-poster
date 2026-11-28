# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

## Architecture (authoritative)

- Monorepo: `apps/web` (React+Vite+TanStack Router+Query → Pages), `apps/worker` (Hono on Workers + D1 + Cron), `packages/render` (Markdown→LinkedIn renderer + shared types), `apps/cli` (zero-dep Node CLI). Full map + commands in `README.md`.
- Worker routes: `apps/worker/src/index.ts` (Hono). **Auth gate: `apps/worker/src/gate.ts`** (route tiers + middleware) and `apps/worker/src/auth.ts` (password check, session tokens, login throttle). Scheduler logic: `apps/worker/src/scheduler.ts`. D1 repo: `apps/worker/src/db.ts`. LinkedIn client: `apps/worker/src/linkedin.ts`. OAuth: `apps/worker/src/oauth.ts`. AI providers: `apps/worker/src/ai.ts`.
- Renderer rules (locked): `packages/render/src/renderer.ts` + tests in `packages/render/test/renderer.test.ts`. Preview == posted text because web and worker import the same `renderMarkdown`.

## Sharp edges (learned)

- **Every non-public route goes through one gate** (`app.use('*', authGate)`). Tiers: public allowlist, `/api/agent/*` (needs `AGENT_TOKEN`), everything else (needs a session token). A new route is session-gated by default — to make it public you must edit `PUBLIC_ROUTES` in `gate.ts` *and* the docs table in `apps/web/src/routes/docs.tsx`.
- **Fail closed, with one dev exception**: missing `APP_PASSWORD`/`AUTH_SECRET` → `503 auth_not_configured`; but `ENVIRONMENT=dev` **and** no `AUTH_SECRET` disables the gate so `pnpm dev` works (login then returns a `dev-bypass` sentinel token). Anything other than `ENVIRONMENT=dev`, including unset, is production semantics.
- **Sessions are stateless** (HMAC-SHA256 of `{sub:'owner',iat,exp}` with `AUTH_SECRET`, 30-day default, `SESSION_TTL_SECONDS` override). No session table, no users/roles — single operator by design. `AGENT_TOKEN` is only accepted on `/api/agent/*`; a session token is not accepted there either.
- **Login throttle is per-isolate in-memory** (`Map` keyed by `cf-connecting-ip`, 5 failures / 15 min). Isolates are ephemeral and unshared, so production needs a Cloudflare WAF rate-limit rule on `POST /api/auth/login` as the durable layer.
- **CORS is an explicit allowlist** (origin of `APP_URL` + localhost/127.0.0.1:5173), `Authorization` + `Content-Type` allowed. Never go back to `origin: '*'`.
- **D1 local schema init must use `prepare(stmt).run()` with single-line SQL**, one statement per call. The local workerd D1 `exec()` fails with `D1_EXEC_ERROR: incomplete input` on multi-line or multi-statement strings. See `SCHEMA_STATEMENTS` in `apps/worker/src/db.ts`.
- **LinkedIn access token is stored encrypted (AES-GCM) in D1**, keyed by the `TOKEN_ENCRYPTION_KEY` Worker secret — Worker secrets cannot be written at runtime, but the token changes on every re-auth. See `apps/worker/src/crypto.ts`.
- **Never republish guard**: `Repo.updatePost`/`deletePost` reject `POSTED` posts (409). Editing/rescheduling only touches PENDING/FAILED/AUTH_NEEDED.
- LinkedIn posting: `POST /v2/ugcPosts`, header `X-Restli-Protocol-Version: 2.0.0`, `author` = `urn:li:person:{oidc sub}`, 3,000-char text cap, single URL → `ARTICLE` link card. Access tokens last 60 days, no silent refresh → "Reconnect LinkedIn" banner.
- Cron every 15 min, capped at `DEFAULT_DAILY_CAP` (5) posts/UTC-day.
- **`VITE_API_URL` is baked into the web bundle at build time** and is not declared in `turbo.json`, so turbo's cache key ignores it — a cached build can ship the old worker URL. Build production with `--force` (see the README deploy runbook).

## Running

```bash
pnpm install
pnpm dev          # render watch + wrangler dev (8787) + vite dev (5173) — not turbo-driven
pnpm test         # turbo run test  (render + worker + web vitest)
pnpm typecheck    # turbo run typecheck
pnpm build        # turbo run build (render → worker typecheck + web vite build)
```

- Build/typecheck/test run through Turborepo (`turbo.json`); the only real task edge is `^build` → `packages/render/dist` before worker/web. `deploy` is intentionally not a turbo task (`turbo run deploy` errors), so no pipeline can deploy. CI: `.github/workflows/ci.yml` (typecheck → test → build, no secrets, no deploy).
- `pnpm dev` stays a plain pnpm script (not turbo) because turbo would start the watchers before `packages/render/dist` exists.
- Worker needs `apps/worker/.dev.vars` (copy from `.dev.vars.example`). No Cloudflare auth required for local dev.
- Manual scheduler trigger (dev only): `POST /api/debug/run-scheduler` (session-gated like everything else).
- Worker HTTP tests drive the real Hono app via `app.fetch(request, env)` with a fake D1 (`apps/worker/test/helpers.ts`) and need no workerd.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
