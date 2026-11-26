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
| `test` | `render` + `worker` vitest suites, after `^build` |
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

The worker also exposes a dev-only manual scheduler trigger at
`POST http://localhost:8787/api/debug/run-scheduler` (instead of waiting for
the 15-min cron).

### Quick API smoke test

```bash
curl http://localhost:8787/health
curl -X POST http://localhost:8787/api/posts -H 'Content-Type: application/json' \
  -d '{"posts":[{"markdown":"# Hello\n\n- one\n- two","scheduled_at":"2026-12-01T10:00:00Z"}]}'
curl http://localhost:8787/api/stats
```

### CLI

```bash
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 status
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 list
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 parse posts.md
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 add posts.md --at "2026-12-01T09:00:00Z"
```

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
| `apps/worker/wrangler.toml` `[vars]` | `APP_URL`, `LINKEDIN_REDIRECT_URI`, `DEFAULT_DAILY_CAP`, `ENVIRONMENT` |
| Worker secrets (`.dev.vars` locally, `wrangler secret put` in prod) | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY`, `DEEPSEEK_API_KEY`, `AGENT_TOKEN` (optional) |

**Token storage note:** Cloudflare Worker secrets cannot be written at runtime,
so the 60-day LinkedIn access token (which changes on every re-auth) is stored
**encrypted (AES-GCM) in D1**, with the key held in the `TOKEN_ENCRYPTION_KEY`
Worker secret. See `apps/worker/src/crypto.ts`.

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
wrangler deploy

# Web (Pages)
cd apps/web
VITE_API_URL=https://linkedin-poster-worker.<account>.workers.dev pnpm build
wrangler pages deploy dist
```

## Commands

```bash
pnpm build       # turbo run build            (render → worker typecheck + web build)
pnpm typecheck   # turbo run typecheck        (all packages)
pnpm test        # turbo run test             (render + worker unit tests)
pnpm dev         # render watch + wrangler dev + vite dev
```
