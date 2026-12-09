# LinkedIn Poster — Roadmap

Personal LinkedIn post automation for a single user, at $0.

**Vision:** write posts in Markdown (or drop in Markdown files), schedule them far ahead, and let a free cloud scheduler post them automatically — with a local AI assistant to draft and edit, and a dashboard to manage the queue.

## MVP (build order)

1. **LinkedIn connect** — one-click OAuth sign-in to the personal profile via the self-serve "Share on LinkedIn" product.
2. **Markdown editor + live preview** — write in Markdown; see the exact plain text that will post.
3. **Markdown file upload** — drop in `.md` files; each may hold multiple posts separated by `---`, each with its own schedule time.
4. **Far-ahead scheduling** — any date/time, no horizon cap, timezone-aware.
5. **Preferred time slots** — set default posting times so scheduling is one click (still overridable per post).
6. **Auto-posting** — free cloud scheduler (Cloudflare Workers cron + D1) publishes at the scheduled time, even when the Mac is off.
7. **Dashboard** — a list of pending posts you can edit, reschedule, or remove; counts of posted vs pending, plus a posted history with LinkedIn links.
8. **AI draft & edit** — pluggable providers: **DeepSeek** (cloud, existing access) and **Ollama** (local, $0). Draft from notes; rewrite, shorten, change tone, add a hook. Pick the default in settings.
9. **CLI / agent access** — an external agent (or CLI) composes multiple Markdown posts and schedules them; they land in the app where you can review and edit.
10. **Reconnect reminder** — a banner when the ~60-day LinkedIn token nears expiry (a LinkedIn rule; one-click re-auth).
11. **First comment** — optionally auto-post one comment under a post (the usual home for a link, since a link in the body can cost reach). Settable per post in the composer, in frontmatter (`first_comment:`), or via the API; rendered with the same renderer as the body. Publish and comment outcomes are independent, so a failing comment never fails or republishes the post.

## Future (priority order)

1. Recurring posts — repeat a post on a cycle (opt-in, low frequency).
2. Threads — split one long post into a series.
3. Hashtag suggestions.
4. AI post ideas — generate a batch of post ideas from a topic.
5. RSS / notes → drafts — review before posting.
6. PDF carousels — LinkedIn document-style posts.

## Not building

- Multi-account / team features.
- LinkedIn engagement analytics (likes, reach, impressions) — not self-serve accessible via API.
- Auto-DM / auto-comment engagement automation.
- AI image/video generation.
- Mobile apps / browser extensions.

## Stack (locked)

- **Frontend:** React + Vite + TypeScript + TanStack Router + TanStack Query (Cloudflare Pages).
- **Backend:** Hono + TypeScript on Cloudflare Workers, D1 (SQLite), Cron Trigger, Workers Secrets.
- **Shared:** `packages/render` — Markdown → LinkedIn plain text.
- **AI:** pluggable provider (DeepSeek cloud or local Ollama).
- **Monorepo:** `apps/web`, `apps/worker`, `packages/render`. Total $0.
