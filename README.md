# LinkedIn Poster

Markdown-first composing and scheduling for a single LinkedIn account. Write
posts in Markdown files, preview the exact plain text LinkedIn will receive,
schedule them far ahead, and let a Cloudflare Workers cron publish them. A
pluggable AI provider can draft and edit, and a CLI/HTTP API lets a script or
agent queue posts the same way. Runs on Cloudflare's free tier, so it costs $0
to self-host for one person.

## Quickstart

**Bring your own credentials.** The project ships no shared credentials and
operates no hosted service. You create your own LinkedIn developer app and
supply your own `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` (plus your own
Cloudflare account if you deploy). Nothing here talks to a server run by the
project's authors; there is no sign-up, no proxy and no default API keys.

Run it locally (Node 20+, pnpm 10, no Cloudflare account or LinkedIn app needed
for the UI to start):

```bash
pnpm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # fill in secrets as needed
pnpm dev
```

- Web UI: http://localhost:5173
- Worker API: http://localhost:8787 (`GET /health`)

Composing, scheduling and the preview all work at this point. Actually posting
to LinkedIn requires your own app credentials and a redirect URI — see
[LinkedIn setup](#linkedin-setup-once-before-real-posting).

Going live on your own Cloudflare account is a separate, one-time runbook:
[Deploying to production](#deploying-to-production). The sections below cover
prior art and scope first, then the full runbook and the internals.

## Prior art / why this exists

The closest tools are [Postiz](https://github.com/gitroomhq/postiz-app) (open
source, AGPL, multi-network scheduling) and
[Typefully](https://typefully.com/) (polished writing and scheduling for X and
LinkedIn), and LinkedIn itself ships a free native scheduler in the composer.
All of them are good at what they do, and if you want a rich-text editor and a
hosted dashboard, use one of them.

The gap this fills is narrower: Postiz deliberately has no Markdown editor for
LinkedIn, and Typefully does not let you edit the Markdown source. Here the
source of truth is a Markdown file — under version control, diffable, editable
in whatever editor you already use — and the app's only job is to render that
Markdown to the exact plain text LinkedIn accepts and publish it on schedule.
That is the whole idea; it is not a claim that this is a better scheduler.

## What this is / what it isn't

- **Single-operator, self-hosted, by design.** One password, one LinkedIn
  account, one deployment. There are no users, roles or session tables.
- **Not multi-tenant.** Running it for a second person means a second
  deployment.
- **Not a SaaS.** There is no hosted instance and no shared credentials.
- **No engagement analytics.** Likes, impressions and reach are not available
  through LinkedIn's self-serve API, so they are not shown.
- **No engagement automation.** No auto-DM, no auto-comment, no auto-connect.
  The app posts the posts you schedule and nothing else.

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
task — `turbo run deploy` fails with "Could not find task", so a local build
pipeline cannot accidentally deploy. Production deploys run from
`.github/workflows/deploy.yml` on every push to `main` (see below).

### CI

`.github/workflows/ci.yml` runs on every PR and every push to `main`:
checkout → pnpm 10.7.1 (`pnpm/action-setup`) → Node 22 with pnpm store cache →
`pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm test` → `pnpm build`,
with `.turbo` restored from `actions/cache` keyed on `pnpm-lock.yaml`. Superseded
runs on the same ref are cancelled. No secrets, no deploy step.

`.github/workflows/deploy.yml` runs on every push to `main` (and on-demand via
`workflow_dispatch`). It repeats the same `typecheck` → `test` → `build` gate,
applies pending D1 migrations, deploys the worker, then builds the web app with
`VITE_API_URL=https://linkedin-poster-worker.puffythoughts.workers.dev` and
deploys it to Cloudflare Pages. It needs the repo secrets
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and a concurrency group
queues deploys so two pushes can never deploy at once. Migrations are
forward-only and non-lossy; `pnpm test` fails a migration that contains an
unapproved destructive statement (see `apps/worker/test/migrations-guard.test.ts`).

## Local development

Prereqs: Node 20+, pnpm 10. No Cloudflare account needed for local dev.

```bash
pnpm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # fill in secrets as needed
pnpm dev
```

- Worker: http://localhost:8787 (API, `/health`)
- Web:   http://localhost:5173 (proxies `/api` and `/health` to the worker)

`apps/worker/wrangler.toml` commits the production `[vars]` (`ENVIRONMENT =
"production"`, the production `LINKEDIN_REDIRECT_URI`, the real `database_id`).
`wrangler dev` merges `apps/worker/.dev.vars` on top of `[vars]`, so
`.dev.vars.example` overrides `ENVIRONMENT=dev` and
`LINKEDIN_REDIRECT_URI=http://localhost:8787/api/auth/callback` locally; `pnpm
dev` works unchanged as long as you copy `.dev.vars.example` to `.dev.vars`.

Local dev runs with the auth gate **off** only when `APP_URL` (set in
`.dev.vars`, see below) and the request host are both local while
`ENVIRONMENT=dev` and no `AUTH_SECRET` is set in `.dev.vars`: the login screen
accepts any non-empty password and hands the SPA a `dev-bypass` token. To
exercise real login locally, set both `APP_PASSWORD` and `AUTH_SECRET` (see
“Authentication & access control”).

The worker also exposes a dev-only manual scheduler trigger at
`POST http://localhost:8787/api/debug/run-scheduler` (instead of waiting for
the 15-min cron). It sits behind the session gate like everything else and is
**disabled by default** — set `ENABLE_DEBUG_SCHEDULER=true` in
`apps/worker/.dev.vars` to opt in (`ENVIRONMENT=dev` alone is not enough).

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
- `![alt](url)` → an **image attachment** (see [Image posts](#image-posts)); the
  reference contributes no text and the alt text is not used
- `#tag` / `@Name` → verbatim (hashtags / mentions)
- length capped at 2,950 characters (UTF-16 code units; a safety margin under LinkedIn's documented 3,000)

The UI preview uses the same `packages/render` code as the worker, so the
preview text is byte-for-byte what LinkedIn receives. The preview (and the
dashboard's posted history) renders a LinkedIn-style card — author row, exact
text, full-width image, link card when there is one, and the first comment — so
the image that will attach is shown and nothing is silently dropped. `RenderResult.images` carries the
references and `RenderResult.dropped_link_url` reports a link card that was
discarded because the post has an image.

## Image posts

A post can attach **one image**. `![alt](https://…/x.png)` in the body, or
`image: https://…/x.png` in a per-post frontmatter block (a Markdown file may
use one or the other, not both). The JSON create endpoints (`POST /api/posts`
and `POST /api/agent/posts`) also accept an optional per-post `image_url` string
for a post whose Markdown body has no image reference. `PATCH /api/posts/:id`
accepts an optional `image_url` (string or null): a body image reference wins,
otherwise the explicit value wins (`null` clears it), and when neither is
present the post's existing image is preserved — so a schedule-only edit never
silently drops an image. Publishing is three
LinkedIn calls, in this
order (verified against the Share on LinkedIn guide —
[learn.microsoft.com/linkedin/consumer/integrations/self-serve/share-on-linkedin](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin)):

1. `POST /v2/assets?action=registerUpload` — `registerUploadRequest.recipes =
   ["urn:li:digitalmediaRecipe:feedshare-image"]`, `owner` = the member Person
   URN, `serviceRelationships` = `OWNER` / `urn:li:userGeneratedContent`. The
   response yields `uploadMechanism["…MediaUploadHttpRequest"].uploadUrl` and the
   `value.asset` URN (`urn:li:digitalmediaAsset:…`).
2. `PUT` the raw binary to that `uploadUrl` with the same `Authorization` header.
   LinkedIn's page says “POST” in prose but its own sample is `curl --upload-file`
   (a PUT); the PUT is accepted and is what we send.
3. `POST /v2/ugcPosts` with `shareMediaCategory: "IMAGE"` and
   `media: [{ status: "READY", media: <asset URN> }]` next to
   `shareCommentary.text`.

Pipeline code: `apps/worker/src/media.ts` (download → R2 → register → upload →
share) and `apps/worker/src/linkedin.ts` (the individual calls).

- **Storage:** the binary lives in the R2 bucket bound as `MEDIA`
  (`[[r2_buckets]]` in `apps/worker/wrangler.toml`). It is never written to D1.
  D1 keeps only `image_url` (source), `image_r2_key` (R2 key, reusable on retry)
  and `linkedin_asset_urn` (recorded as soon as step 1 succeeds).
- **A post shows either an image or a link card, never both.** `shareContent`
  cannot carry both and LinkedIn rejects the combination, so when a post has an
  image the link card is dropped (and reported, see above).
- **One image per post.** Two or more references are rejected with an error at
  create/edit/upload time instead of being silently dropped.
- **No alt text.** The `feedshare-image` path has no reliable alt-text field, so
  alt text is not sent and is not claimed in the types, UI or docs.
- **Failures are per step and never fake a publish:** a permanent failure
  (unsupported image type, missing `MEDIA` binding, a permanent 4xx rejection)
  sets the post to `FAILED` with the failing step in `error_log`
  (`MediaError.step`). Transient failures (network error, timeout, `429`/`5xx`)
  are retried: the post goes back to `PENDING` with a short backoff, up to 5
  attempts, before giving up. A `401`/`403` parks it in `AUTH_NEEDED` (and is
  re-enqueued automatically when you reconnect LinkedIn). The post becomes
  `POSTED` only after the share call succeeds.
- **Not supported:** video, documents/carousels, AI image generation, and image
  resizing/optimisation. JPG, PNG and GIF up to 16 MiB (a Worker memory guard).

### First comment (optional, per post)

A link in the post body can cost reach, so the app can publish **one comment
under the post** instead. Set it per post:

- **Composer:** the “First comment (optional)” box under the schedule field. The
  rendered comment appears in the LinkedIn preview card exactly as it will be
  posted.
- **Frontmatter:** `first_comment: <Markdown>` (alias `firstComment`).
  It is a single-line value, and `\n` writes a line break.
- **HTTP:** `first_comment` on `POST /api/posts`, `POST /api/agent/posts` and
  `PATCH /api/posts/:id` (`null` clears it).

It renders through the same `renderMarkdown` as the post body, so preview and
payload match, and it is capped at LinkedIn's 1,250-character comment limit.

Publishing order (see `apps/worker/src/scheduler.ts`): the share is created, the
post is durably marked `POSTED`, and only then is
`POST /v2/socialActions/{postUrn}/comments` called with the URN from the share
response (`x-restli-id` / body `id`, percent-encoded in the path).

**Failure isolation:** publish outcome and comment outcome are stored in
different columns (`status`/`error_log` vs `first_comment_status`/
`first_comment_error`). A failing comment never marks a published post failed,
never retries it and never creates a second share — the error just shows on the
post.

> **Caveat — comment permission.** The app calls the legacy
> `POST https://api.linkedin.com/v2/socialActions/{postUrn}/comments` (same `/v2`
> family as `/v2/ugcPosts`), but current LinkedIn docs document the versioned
> `POST /rest/socialActions/{shareUrn|ugcPostUrn}/comments` with a
> `Linkedin-Version` header, and list **`w_member_social_feed`** as the comment
> permission. This app's OAuth flow asks for **`w_member_social`** only
> (`apps/worker/src/oauth.ts`). If the token lacks the comment permission the
> call fails (`401`/`403`, possibly `429`): the failure is recorded as a comment
> error on the post, the post stays `POSTED`, and nothing is republished. To
> actually publish comments, add the broader scope to the LinkedIn app / consent
> screen and re-connect.

## Configuration & secrets

Two homes: non-secret `[vars]` in `apps/worker/wrangler.toml`, and Worker
secrets. The full name/purpose/consumer matrix is in
[Deploying to production](#deploying-to-production), which is the single
source of truth for both.

**Token storage note:** Cloudflare Worker secrets cannot be written at runtime,
so the 60-day LinkedIn access token (which changes on every re-auth) is stored
**encrypted (AES-GCM) in D1**, with the key held in the `TOKEN_ENCRYPTION_KEY`
Worker secret. The key must be at least 32 characters: connecting fails closed
(redirects to the error page) when it is missing or shorter, rather than
encrypting under a key derived from a weak secret. See `apps/worker/src/crypto.ts`.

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
`GET /api/auth/callback` (OAuth callback; `state` is an HMAC-signed timestamp),
and CORS preflight. **Everything else** under `/api/*` needs a credential — a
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
- **OAuth state is stateless** (`apps/worker/src/oauth.ts`):
  `base64url(payload).base64url(HMAC-SHA256)` over `{ nonce, iat, exp }`, 600 s
  TTL, signed with `AUTH_SECRET` (`LINKEDIN_CLIENT_SECRET` in local dev when
  `AUTH_SECRET` is unset). No D1 row is written, so the public
  `GET /api/auth/login` cannot be used to amplify anonymous writes.
- **Connect fails closed.** The callback refuses to replace an existing
  connection when the newly authorized LinkedIn member differs from the stored
  `person_urn` (disconnect from the UI first to change accounts), and it refuses
  to connect at all when `TOKEN_ENCRYPTION_KEY` is missing or under 32
  characters. `refresh_token` (if LinkedIn ever returns one) is not stored.
- **Brute-force protection (two layers, keyed by `cf-connecting-ip`):** 5
  failures / 15 min → `429` with `Retry-After`, returned *before* any password
  comparison. Layer 1 is a per-isolate in-memory counter (cheap, lost on isolate
  restart); layer 2 is the durable D1 table `login_attempts`
  (`apps/worker/src/loginThrottle.ts`, migration
  `apps/worker/migrations/0002_login_attempts.sql`), one row per IP with a fixed
  15-minute window, pruned opportunistically. A successful login clears both.
  Nothing about the password is ever stored. If D1 cannot be read the login is
  **refused** with `503 { "error": "throttle_unavailable" }` — breaking D1 must
  not be a way to skip throttling.
- **CORS:** only the `APP_URL` origin plus `http://localhost:5173` and
  `http://127.0.0.1:5173`; `Authorization` and `Content-Type` are allowed.
  Arbitrary origins are never reflected.
- **Fail closed:** when `APP_PASSWORD` or `AUTH_SECRET` is missing, gated routes
  answer `503 { "error": "auth_not_configured" }` and password login is refused.
  **Dev exception (local-only, four conditions):** the gate is off only when
  `ENVIRONMENT=dev` **and** `AUTH_SECRET` is unset **and** `APP_URL` is a local
  origin **and** the request hostname is local (`localhost`, `*.localhost`,
  `127.0.0.1`, `[::1]`), so `pnpm dev` works without secrets. A public hostname
  never bypasses, no matter what `ENVIRONMENT` says — the local `APP_URL` check
  is the non-client-forgeable signal: the request hostname is client-supplied
  (a spoofed `Host: localhost` cannot open the gate), while `APP_URL` is the
  worker's own config. `APP_URL` is deliberately **not** committed to
  `wrangler.toml` (it lives in `.dev.vars`), so a deploy that never sets a local
  `APP_URL` can never bypass even if `ENVIRONMENT=dev` ships by accident and
  `AUTH_SECRET` is forgotten. Anything other than `ENVIRONMENT=dev` (including
  unset) is treated as production. Set both secrets, or neither.
- The web app keeps the session token in `localStorage`, sends it as
  `Authorization: Bearer`, and clears it on any 401 or on **Sign out**.
  `APP_PASSWORD` and `AUTH_SECRET` are never shipped to the browser.

### Rate-limiting rules on the login endpoints (operator step)

The Worker's own throttle is durable (D1) but still runs inside Cloudflare; the
edge rules below are the layer that does **not** depend on the Worker's state at
all (they keep working when the Worker is cold, erroring or being flooded).

1. Cloudflare dashboard → your account → **Security** → **WAF** →
   **Rate limiting rules** → **Create rule**.
2. **Rule 1 — password login.** **If incoming requests match** (wirefilter
   expression):
   `http.request.method eq "POST" and http.request.uri.path eq "/api/auth/login"`
   **Rate**: 10 requests per 1 minute, counting by **IP**
   (`cf.colo.id` not needed; leave *Counting characteristics* as IP), action
   **Block** with a custom response status `429`.
3. **Rule 2 — OAuth start (`GET`).** Create a second rule matching:
   `http.request.method eq "GET" and http.request.uri.path eq "/api/auth/login"`
   **Rate**: 30 requests per 1 minute per IP, action **Block** with status `429`.
   The start route is public and now stateless (no D1 write), so this edge rule
   is what keeps a bot from flooding LinkedIn's authorize redirect endpoint.
4. Same rules are available in code with `wrangler`/Terraform
   (`ratelimit` / `http_ratelimit` rules) if you prefer infrastructure as code.

These are the durable outer layer: they are enforced at the edge, before a
request reaches the Worker, so they cannot be bypassed by isolate churn or a D1
outage.

## LinkedIn setup (once, before real posting)

1. Create an app in the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps).
2. Under **Products**, add **Share on LinkedIn** (`w_member_social`).
3. Register the redirect URI to match `LINKEDIN_REDIRECT_URI`
   (e.g. `http://localhost:8787/api/auth/callback` in dev).
4. Put the client id/secret in `.dev.vars` (dev) or Worker secrets (prod).

Access tokens last **60 days** and do not silently refresh for self-serve apps,
so the app shows a "Reconnect LinkedIn" banner when expiry is near.

## Deploying to production

Local dev is the v1 deliverable; this is the runbook for going live once.
Worker config lives in `apps/worker/wrangler.toml`, Pages config in
`apps/web/wrangler.toml`.

### Prerequisites

- Node 20+, pnpm 10, and `pnpm install` run once from the repo root.
- A Cloudflare account. The free plan is enough for one operator: 100k Worker
  requests/day, D1 within the free tier, R2 within the free tier, and cron
  triggers included.
- A LinkedIn app with the **Share on LinkedIn** product (`w_member_social`) —
  see [LinkedIn setup](#linkedin-setup-once-before-real-posting).
- `wrangler` is a dev dependency of both `apps/worker` and `apps/web`, so every
  command below is run as `pnpm exec wrangler …` from that app's directory — no
  global install, no version drift between the two deploys.

### Where each value lives

| Location | Values |
|---|---|
| `apps/worker/wrangler.toml` `[vars]` — committed, non-secret production values | `LINKEDIN_REDIRECT_URI` (`https://linkedin-poster-worker.puffythoughts.workers.dev/api/auth/callback`), `DEFAULT_DAILY_CAP`, `ENVIRONMENT="production"`, optional `SESSION_TTL_SECONDS` |
| optional opt-in var (not committed; `.dev.vars` locally, dashboard/var in prod) | `ENABLE_DEBUG_SCHEDULER="true"` for `POST /api/debug/run-scheduler` — leave unset in production |
| Worker secrets — `pnpm exec wrangler secret put` in production, `apps/worker/.dev.vars` locally | the eight names below |
| `.dev.vars` only (local dev) | `APP_URL` (local origin), plus `ENVIRONMENT=dev` and the localhost `LINKEDIN_REDIRECT_URI` overriding the committed production `[vars]` |
| GitHub repository secrets (deploy workflow) | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` |

`wrangler dev` merges `.dev.vars` on top of `[vars]`, so the local overrides in
`apps/worker/.dev.vars.example` keep `pnpm dev` working with the committed
production values in `wrangler.toml`.

`APP_URL` is intentionally absent from the committed `wrangler.toml` so a deploy
can never inherit a local origin; set it to the deployed Pages origin in
production. Do **not** add it back to `[vars]`: a `[vars]` entry always wins over
a secret of the same name on deploy, and the whole point is that a deploy without
a local origin can never trigger the dev bypass.

`LINKEDIN_REDIRECT_URI` is the opposite case: it is a committed `[vars]` entry,
so a same-named secret would be overwritten by it. Edit the file for it, and use
secrets only for the names below.

| Secret | Purpose | Used by |
|---|---|---|
| `APP_PASSWORD` | operator password checked by `POST /api/auth/login` | browser operator |
| `AUTH_SECRET` | HMAC key that signs and verifies session tokens | worker (`apps/worker/src/auth.ts`) |
| `AGENT_TOKEN` | bearer token accepted on `/api/agent/*` only | CLI / external agents |
| `LINKEDIN_CLIENT_ID` | LinkedIn OAuth app id | OAuth authorize + code exchange |
| `LINKEDIN_CLIENT_SECRET` | LinkedIn OAuth app secret | code exchange |
| `TOKEN_ENCRYPTION_KEY` | AES-GCM key encrypting the 60-day LinkedIn access token at rest in D1 (must be ≥ 32 characters; connect is refused otherwise) | `apps/worker/src/crypto.ts` |
| `DEEPSEEK_API_KEY` | cloud AI provider key | `/api/ai` drafting |
| `APP_URL` | Pages origin — CORS allowlist entry + post-OAuth redirect target | worker |

That is eight secrets; the numbered steps below set all of them.

### Steps

1. **Log in to Cloudflare.**

   ```bash
   cd apps/worker
   pnpm exec wrangler login
   ```

2. **Create the D1 database and the R2 bucket.** `apps/worker/wrangler.toml`
   already commits the production `database_id`
   (`634987d8-722b-43a7-b707-0ba2d19a5ebf`) for this deployment; when you
   self-host on your own account, create a database and replace that value with
   the returned id. The deploy workflow applies pending migrations before every
   worker deploy; to apply them by hand:

   ```bash
   cd apps/worker
   pnpm exec wrangler d1 create linkedin-poster-db        # self-hosting only
   pnpm exec wrangler d1 migrations apply linkedin-poster-db --remote
   pnpm exec wrangler r2 bucket create linkedin-poster-media             # image posts
   ```

   The R2 bucket is bound as `MEDIA` in `apps/worker/wrangler.toml`. Keep the
   bucket name in sync with that binding (or edit both). Without the bucket,
   text and link posts publish normally and image posts fail with
   `R2 binding "MEDIA" is not configured on this Worker…`. Local `wrangler dev`
   simulates the bucket on disk, so no account or bucket is needed for dev.

   The worker also creates its tables on first request (`Repo.init()` /
   `SCHEMA_STATEMENTS` in `apps/worker/src/db/schema.ts`), but applying migrations
   keeps `wrangler d1 migrations list` honest (the login throttle table is
   `0002_login_attempts`, the image columns are `0003_media`, the first-comment
   columns are `0004_first_comment`, the publish retry columns are
   `0005_publish_retry`, and `0005_drop_oauth_states` removes the
   now-unused `oauth_states` table). Note that migrations are not idempotent by
   design (`0003_media` runs plain `ALTER TABLE … ADD COLUMN`), so apply each one
   once; the runtime fallback tolerates an already-added column. Migrations are
   never applied by a build or by `wrangler deploy` — they are applied by the
   deploy workflow's `wrangler d1 migrations apply --remote` step before the
   worker deploy (or by this command, or by that runtime fallback).

   Migrations are **forward-only and non-lossy**: never edit an applied
   migration file, and never `DROP`/`DELETE`/`TRUNCATE` data in a new one. To
   change shape, add a new migration that adds columns and backfills. A
   genuinely destructive migration needs the operator's approval and a
   `-- destructive-approved: <reason>` marker comment; `pnpm test`
   (`apps/worker/test/migrations-guard.test.ts`) rejects unmarked destructive
   migrations.

3. **Create the Pages project on the first bootstrap deploy.** Subsequent
   merges to `main` deploy it automatically from `.github/workflows/deploy.yml`.

   ```bash
   # from the repo root — builds packages/render first, then apps/web
   VITE_API_URL=https://linkedin-poster-worker.puffythoughts.workers.dev \
     pnpm exec turbo run build --filter=@linkedin-poster/web --force
   cd apps/web
   pnpm exec wrangler pages deploy dist --project-name linkedin-poster-web --branch main
   ```

   `VITE_API_URL` is baked into the bundle at build time. `apps/web/turbo.json`
   declares it as a `build` cache input, so changing the URL already invalidates
   the cache; `--force` is kept as a harmless belt-and-braces. The worker URL is
   the worker name from `apps/worker/wrangler.toml` (`linkedin-poster-worker`)
   plus your `workers.dev` subdomain, so you can predict it; if it turns out
   different (or you self-host under another account), change the
   `VITE_API_URL` values in `.github/workflows/deploy.yml` and re-run the
   workflow.

   `apps/web/public/_redirects` (`/* /index.html 200`) ships in `dist` and gives
   Pages the SPA fallback it does not have built in. Keep it: without it every
   deep link and refresh 404s, and the LinkedIn connect flow breaks, because the
   OAuth callback lands on `/auth/success` (or `/auth/error`) by full page
   navigation. If you ever connect the Pages project to Git instead of deploying
   a prebuilt `dist`, set `VITE_API_URL` as a build-time environment variable in
   the Pages project — a Git build ignores your shell.

4. **Point the worker at both URLs.** The production values are already
   committed in `apps/worker/wrangler.toml` `[vars]`
   (`LINKEDIN_REDIRECT_URI = "https://linkedin-poster-worker.puffythoughts.workers.dev/api/auth/callback"`,
   `ENVIRONMENT = "production"`; edit them there if you self-host under a
   different origin). `APP_URL` is a Worker secret — it is deliberately **not**
   committed to `wrangler.toml`:

   ```bash
   cd apps/worker
   pnpm exec wrangler secret put APP_URL   # https://linkedin-poster-web.pages.dev (also the CORS allowlist)
   ```

   Leave `DEFAULT_DAILY_CAP = "5"` unless you want a different daily limit.
   `ENVIRONMENT = "production"` closes the local dev bypass — anything other
   than `dev` (including unset) is treated as production; local `pnpm dev`
   overrides it to `dev` through `apps/worker/.dev.vars`. The bypass also
   requires a local `APP_URL` and a local request hostname, so it cannot fire
   on a public hostname even if this step is forgotten. The manual scheduler
   trigger (`POST /api/debug/run-scheduler`) is disabled unless
   `ENABLE_DEBUG_SCHEDULER="true"` is explicitly set, so it is never exposed by
   a forgotten `ENVIRONMENT`.

5. **Set the seven remaining secrets** (each command reads the value from
   stdin):

   ```bash
   cd apps/worker
   openssl rand -base64 48 | pnpm exec wrangler secret put APP_PASSWORD
   openssl rand -base64 48 | pnpm exec wrangler secret put AUTH_SECRET
   openssl rand -base64 48 | pnpm exec wrangler secret put AGENT_TOKEN
   openssl rand -base64 32 | pnpm exec wrangler secret put TOKEN_ENCRYPTION_KEY   # must be >= 32 chars
   pnpm exec wrangler secret put LINKEDIN_CLIENT_ID     # LinkedIn Developer Portal → Auth
   pnpm exec wrangler secret put LINKEDIN_CLIENT_SECRET
   pnpm exec wrangler secret put DEEPSEEK_API_KEY       # https://platform.deepseek.com
   ```

   If the worker has never been deployed, wrangler asks whether to create a
   draft worker of that name first — answer yes; step 6 replaces it. Keep the
   generated `APP_PASSWORD`, `AGENT_TOKEN` and `TOKEN_ENCRYPTION_KEY` in a
   password manager — they are not retrievable from Cloudflare afterwards.

6. **Deploy.** Production deploys are automated: add the repository secrets
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, then merge to `main` (or
   run **Deploy** via `workflow_dispatch`). The workflow runs
   `typecheck`/`test`/`build`, applies pending D1 migrations, deploys the
   worker (which installs the */15 cron trigger), then builds and deploys the
   web app. To deploy the worker by hand before the first workflow run:

   ```bash
   cd apps/worker
   pnpm exec wrangler deploy
   ```

   `deploy` is intentionally not a turbo task, so no local build pipeline
   deploys. Everything gated answers `503 auth_not_configured` until the
   secrets from steps 4–5 are in place — that is the fail-closed default, not
   a bug.

7. **Register the redirect URI** in the LinkedIn Developer Portal (your app →
   **Auth**), exactly as it appears in `LINKEDIN_REDIRECT_URI` — scheme, host
   and path included, no trailing slash. Add the **Share on LinkedIn** product
   (`w_member_social`) under **Products** if you have not already.

8. **First login and connect.** Open the Pages URL, sign in with
   `APP_PASSWORD`, then click **Connect LinkedIn**. The OAuth callback lands on
   `LINKEDIN_REDIRECT_URI` and redirects back to `APP_URL`.

### Verify the deploy

```bash
W=https://linkedin-poster-worker.<account>.workers.dev

# 1. Liveness: expect 200 and a JSON body
curl -i $W/health

# 2. The auth gate is on: expect 401 {"error":"unauthorized"} with no credential
curl -i $W/api/posts

# 3. Secrets arrived: expect all eight names (no values are printed)
cd apps/worker && pnpm exec wrangler secret list

# 4. Schema is applied: all migrations show as applied
pnpm exec wrangler d1 migrations list linkedin-poster-db --remote

# 5. Image storage is bound: expect the MEDIA bucket name
pnpm exec wrangler r2 bucket list | grep linkedin-poster-media

# 6. The agent namespace works with AGENT_TOKEN (export it first: AGENT_TOKEN=…)
curl -s -X POST -H "Authorization: Bearer $AGENT_TOKEN" \
  -H 'Content-Type: application/json' -d '{"posts":[]}' $W/api/agent/posts
#    expect 400 {"error":"Expected { posts: [{ markdown, scheduled_at }] }"} — the gate passed

# 7. Log in from the shell (proves APP_PASSWORD + AUTH_SECRET are wired; export
#    it from your password manager first: APP_PASSWORD=…)
curl -s -X POST $W/api/auth/login -H 'Content-Type: application/json' \
  -d "{\"password\":\"$APP_PASSWORD\"}" | head -c 120

# 8. Live logs while you click around the UI
pnpm exec wrangler tail
```

A `503 {"error":"auth_not_configured"}` in (2) means `APP_PASSWORD` or
`AUTH_SECRET` never made it to the worker — fix step 5, not the gate. A
`503 {"error":"throttle_unavailable"}` in (6) means D1 is unreachable, so the
login throttle cannot record failures and login is refused on purpose.

Before running (6) and (7), export the values from your password manager
(`AGENT_TOKEN=…`, `APP_PASSWORD=…`). An empty variable sends an empty password
and (6) returns `401 {"error":"invalid_credentials"}`, which is a missing
export, not a broken deploy.

The login throttle table should also exist (it is created by migration `0002`
and, failing that, on the first login attempt):

```bash
cd apps/worker
pnpm exec wrangler d1 execute linkedin-poster-db --remote --command \
  "SELECT count(*) AS failures FROM login_attempts"
```

In the browser: hard-refresh a deep link such as `/docs` (SPA fallback), then
schedule one post for the next quarter-hour from the UI and confirm it flips to
`POSTED` on the next `*/15` tick. (`POST /api/debug/run-scheduler` is the fast
path in local dev only, and only when `ENABLE_DEBUG_SCHEDULER=true` is set.)

### Hardening checklist before you share the URL

- Add the Cloudflare **WAF rate-limiting rules** on `POST /api/auth/login` and
  `GET /api/auth/login` — see
  [Rate-limiting rules on the login endpoints](#rate-limiting-rules-on-the-login-endpoints-operator-step).
  They are the layer that does not depend on the Worker's state at all.
- Leave `ENABLE_DEBUG_SCHEDULER` unset in production (`POST /api/debug/run-scheduler`
  answers 404 without it).
- Confirm `ENVIRONMENT = "production"` and `APP_URL` are set (steps 4–5), and
  that `pnpm dev` still works locally with your `.dev.vars`.
- Keep `APP_PASSWORD`, `AUTH_SECRET`, `AGENT_TOKEN` and `TOKEN_ENCRYPTION_KEY`
  in a password manager and note that rotating them has consequences (see
  **Warnings** below).

### Updating an existing deployment

Merging to `main` updates everything automatically via
`.github/workflows/deploy.yml`: pending D1 migrations, then the worker, then the
web app. To do it by hand (for example before the workflow is wired up):

```bash
# from the repo root
pnpm install                                                  # if dependencies changed
cd apps/worker
pnpm exec wrangler d1 migrations apply linkedin-poster-db --remote   # forward-only schema
pnpm exec wrangler deploy                                     # worker first

# back at the repo root: rebuild the SPA against the worker URL
cd ../..
VITE_API_URL=https://linkedin-poster-worker.puffythoughts.workers.dev \
  pnpm exec turbo run build --filter=@linkedin-poster/web --force
cd apps/web
pnpm exec wrangler pages deploy dist --project-name linkedin-poster-web --branch main
```

Deploy the worker before the web app: the new API is additive for the old UI for
a few seconds, whereas a new UI calling endpoints that do not exist yet would
show errors. Never re-run `wrangler d1 create` and never edit `database_id` for an
existing database — that is how you lose the posts. Migrations are forward-only
and non-lossy: never edit an applied migration, and never add a destructive
statement without the operator's approval and a `-- destructive-approved:
<reason>` marker comment (`pnpm test` enforces this).

### Rolling back

- **Worker:** `pnpm exec wrangler deployments list` (from `apps/worker`) to see
  versions, then `pnpm exec wrangler rollback [<version-id>]`.
- **Pages:** dashboard → Workers & Pages → `linkedin-poster-web` →
  **Deployments** → pick the previous deployment → **Rollback**.
- **D1:** schema changes are forward-only. `0002_login_attempts` is additive
  (`CREATE TABLE IF NOT EXISTS`) and `0004_first_comment` / `0005_publish_retry`
  only add `posts` columns (`ALTER TABLE … ADD COLUMN`), so an older worker still runs
  against the newer schema. `0005_drop_oauth_states` is the one destructive
  migration — it drops the `oauth_states` table, which is safe because the OAuth
  state is now stateless (nothing reads or writes it); it carries a
  `-- destructive-approved:` marker for the migration guard. Any future
  destructive change needs the operator's approval, its own migration and a data
  backup (`wrangler d1 export`).

### Optional: custom domains

- Add the domain to the Pages project, then re-set `APP_URL` to that exact
  origin (scheme + host, no path, no trailing slash) and redeploy nothing — the
  worker reads it per request. CORS allows only the `APP_URL` origin, so `www.`
  and apex are different projects as far as the SPA is concerned.
- If you put a custom domain in front of the **worker**, update
  `LINKEDIN_REDIRECT_URI` (committed `[vars]`) and the LinkedIn redirect URI to
  the new host, and rebuild the web app with the new `VITE_API_URL`.

### Using the CLI against production

```bash
LINKEDIN_POSTER_BASE=https://linkedin-poster-worker.<account>.workers.dev \
  LINKEDIN_POSTER_PASSWORD="$APP_PASSWORD" \
  node apps/cli/linkedin-posts.mjs status

AGENT_TOKEN="$AGENT_TOKEN" LINKEDIN_POSTER_BASE=https://linkedin-poster-worker.<account>.workers.dev \
  node apps/cli/linkedin-posts.mjs add posts.md --at "2026-12-01T09:00:00Z"
```

`--base` takes precedence over `LINKEDIN_POSTER_BASE`; `LINKEDIN_POSTER_TOKEN`
accepts an existing session token instead of the password.

### Warnings

- **Never change `TOKEN_ENCRYPTION_KEY` after the first LinkedIn connect.** The
  access token is stored encrypted in D1 under that key; a new key makes the
  stored token undecryptable and you have to reconnect LinkedIn. There is no
  re-key path. The key must be at least 32 characters — connecting fails closed
  otherwise.
- **Rotating `AUTH_SECRET` logs everyone out.** Every issued session token is
  signed with it, so all browsers and CLIs must log in again.
- **Set both `APP_PASSWORD` and `AUTH_SECRET`, or neither.** The gate is off
  *only* for the local dev bypass (`ENVIRONMENT=dev`, no `AUTH_SECRET`, a local
  `APP_URL` origin, and a local request hostname). Every other combination
  fails closed with `503`.
- **`APP_URL` must be the Pages origin exactly** — scheme + host, no trailing
  slash, no path. It is both the CORS allowlist entry and the post-OAuth
  redirect target, so a mismatch breaks the SPA with opaque CORS errors.
- **LinkedIn access tokens last 60 days and do not silently refresh.** The app
  shows a "Reconnect LinkedIn" banner near expiry; reconnect from the UI (the
  D1-backed token is re-encrypted, `TOKEN_ENCRYPTION_KEY` stays the same).
- **A first comment can fail without failing the post.** That is by design: the
  post stays `POSTED` and the error is recorded per post
  (`first_comment_error`). Fix it by hand on LinkedIn — there is no automatic
  retry, because a retry loop could double-comment or tempt a republish.

Local dev mirrors the same names: copy `apps/worker/.dev.vars.example` to
`apps/worker/.dev.vars` (gitignored) and fill in what you need. The dev bypass
that skips login only applies when `APP_URL` (set in `.dev.vars`) and the
request host are both local, with `ENVIRONMENT=dev` and no `AUTH_SECRET`.

## Commands

```bash
pnpm build       # turbo run build            (render → worker typecheck + web build)
pnpm typecheck   # turbo run typecheck        (all packages)
pnpm test        # turbo run test             (render + worker + web tests)
pnpm dev         # render watch + wrangler dev + vite dev
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to run the tests and checks, and
what a pull request is expected to look like.

## License

Licensed under the **GNU Affero General Public License v3.0 or later**
(`AGPL-3.0-or-later`) — see [LICENSE](LICENSE) for the full text.

If you run a modified version of this app as a network service, section 13 of
the AGPL requires you to offer its users the corresponding source.
