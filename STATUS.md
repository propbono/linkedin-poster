# LinkedIn Poster — Status

Snapshot as of 2026-10-29.

## Implemented (in local main, verified)

1. **LinkedIn connect** — OAuth "Share on LinkedIn" + the 60-day reconnect flow
2. **Markdown editor + live preview** — byte-exact preview of what posts
3. **Markdown file upload** — one file, many posts (`---` separated, frontmatter)
4. **Far-ahead scheduling** — any date/time, no horizon cap
5. **Preferred time slots** — default posting times in settings
6. **Auto-posting scheduler** — 15-min cron (manual trigger in local dev)
7. **Dashboard** — pending list with edit/reschedule/remove + posted/pending counts
8. **AI draft/edit** — DeepSeek + Ollama, pluggable
9. **CLI / agent access** — CLI + `/api/agent/posts` endpoint
10. **Reconnect reminder** — expiry banner
11. **Docs page** — `/docs` (API + CLI + agent how-to)
12. **Access control** — single-operator auth gate: operator password → 30-day session
    token for the browser, `AGENT_TOKEN` for `/api/agent/*`, explicit CORS allowlist,
    per-IP login throttle, fail-closed when secrets are missing
13. **First comment** — optional per-post comment published right after the share
    (`POST /v2/socialActions/{urn}/comments`); separate comment status/error so a
    failed comment never fails or republishes the post

## Implemented, needs one-time setup to use

- **Real posting** — create a LinkedIn dev app + add "Share on LinkedIn"; credentials → `apps/worker/.dev.vars`
- **AI** — add `DEEPSEEK_API_KEY` to `apps/worker/.dev.vars` (or run Ollama)
- **Login (before any public deploy)** — set `APP_PASSWORD`, `AUTH_SECRET` and
  `AGENT_TOKEN` Worker secrets and `ENVIRONMENT = "production"`; a WAF rate-limit
  rule on `POST /api/auth/login` is recommended (see README "Deploying to production")

## Still pending (future features)

1. Recurring posts
2. Threads (split one post into a series)
3. Hashtag suggestions
4. AI post ideas (generate a batch from a topic)
5. RSS / notes → drafts
6. PDF carousels

## Pending infrastructure / decisions

- **Live Cloudflare deployment** — code is deploy-ready; needs Cloudflare sign-in (`wrangler login`)
- **3 multi-tenancy tweaks** — per-user id / token store / cron loop (only if going the product route)
- **2 monetization decisions** — go/no-go + compliance path

## Out of scope

Multi-account/team features · LinkedIn engagement analytics · auto-DM/auto-comment · AI image/video generation · mobile apps/browser extensions
