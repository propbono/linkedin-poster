# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

## Architecture (authoritative)

- Monorepo: `apps/web` (React+Vite+TanStack Router+Query → Pages), `apps/worker` (Hono on Workers + D1 + Cron), `packages/render` (Markdown→LinkedIn renderer + shared types), `apps/cli` (zero-dep Node CLI). Full map + commands in `README.md`.
- Worker routes: `apps/worker/src/index.ts` (Hono). **Auth gate: `apps/worker/src/gate.ts`** (route tiers + middleware), `apps/worker/src/auth.ts` (password check, session tokens) and `apps/worker/src/loginThrottle.ts` (login brute-force throttle: per-isolate memory + durable D1 `login_attempts`). Scheduler logic: `apps/worker/src/scheduler.ts`. D1 repo: `apps/worker/src/db.ts`. LinkedIn client: `apps/worker/src/linkedin.ts`. OAuth: `apps/worker/src/oauth.ts`. AI providers: `apps/worker/src/ai.ts`.
- Renderer rules (locked): `packages/render/src/renderer.ts` + tests in `packages/render/test/renderer.test.ts`. Preview == posted text because web and worker import the same `renderMarkdown`.

## Sharp edges (learned)

- **Every non-public route goes through one gate** (`app.use('*', authGate)`). Tiers: public allowlist, `/api/agent/*` (needs `AGENT_TOKEN`), everything else (needs a session token). A new route is session-gated by default — to make it public you must edit `PUBLIC_ROUTES` in `gate.ts` *and* the docs table in `apps/web/src/routes/docs.tsx`.
- **Fail closed, with one local-only dev exception**: missing `APP_PASSWORD`/`AUTH_SECRET` → `503 auth_not_configured`. The gate is off only when **all four** hold: `ENVIRONMENT=dev`, no `AUTH_SECRET`, a local `APP_URL` origin, and a local request hostname (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`). `APP_URL` is the non-client-forgeable signal (the worker's own config, not the spoofable `Host` header) and is deliberately **not** committed to `wrangler.toml` — it lives only in `.dev.vars`, so a deploy that never sets a local `APP_URL` can never bypass even if `ENVIRONMENT=dev` ships and `AUTH_SECRET` is forgotten. Never weaken `isDevBypass(env, requestUrl)` to `env`-only. Login then returns a `dev-bypass` sentinel token.
- **Sessions are stateless** (HMAC-SHA256 of `{sub:'owner',iat,exp}` with `AUTH_SECRET`, 30-day default, `SESSION_TTL_SECONDS` override). No session table, no users/roles — single operator by design. `AGENT_TOKEN` is only accepted on `/api/agent/*`; a session token is not accepted there either.
- **Login throttle is two-layered** (`loginThrottle.ts`): per-isolate `Map` (5 failures / 15 min, keyed by `cf-connecting-ip`) plus the durable D1 table `login_attempts` (one row per IP, fixed window, pruned opportunistically — see `migrations/0002_login_attempts.sql`). The check runs **before** the password comparison. If D1 cannot be read the login fails closed (`503 throttle_unavailable`): never fall back to memory-only. A successful login clears both layers. The edge WAF rule on `POST /api/auth/login` (README) is the layer that does not depend on Worker state.
- **Local D1 migrations**: `cd apps/worker && pnpm exec wrangler d1 migrations apply linkedin-poster-db --local` (or `--remote`). Neither `pnpm build` nor `wrangler deploy` applies migrations. Runtime also applies the schema idempotently (`SCHEMA_STATEMENTS` / `LOGIN_ATTEMPT_SCHEMA_STATEMENTS` in `db.ts`), so tests can use the fakes in `apps/worker/test/helpers.ts` without workerd.
- **Cloudflare Pages has no SPA fallback**: `apps/web/public/_redirects` (`/* /index.html 200`) is load-bearing — without it `/docs`, `/compose/<id>` and the OAuth landing pages `/auth/success` / `/auth/error` 404 on hard navigation (the worker redirects there by full page load). Don't delete it; Vite copies `public/` into `dist/`.
- **`[vars]` in `wrangler.toml` override same-named Worker secrets on deploy.** So `APP_URL` must stay a secret only (never re-add it to `[vars]`, or a deploy could inherit a local origin and re-open the dev bypass), while `LINKEDIN_REDIRECT_URI` is a committed var that must be edited in the file. `wrangler` is a devDependency of both `apps/worker` and `apps/web`; run it as `pnpm exec wrangler …` from the app directory.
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

## Licensing & public docs

- The repo is **AGPL-3.0-or-later** (`LICENSE`, plus a `license` field in the root and every workspace `package.json`). New workspace packages need the same field; there is no per-package license variation.
- `README.md`, `AGENTS.md`/`CLAUDE.md` and `CONTRIBUTING.md` are public-facing: keep them free of internal workflow/tooling names. Checks a contributor runs are `pnpm typecheck`, `pnpm test`, `pnpm build` (see `CONTRIBUTING.md`).
- README structure: quickstart (bring-your-own `LINKEDIN_CLIENT_ID`/`LINKEDIN_CLIENT_SECRET`, no hosted service) → prior art → what this is/isn't → then the long production runbook. Keep the quickstart above the runbook and do not document unreleased features as shipped.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
