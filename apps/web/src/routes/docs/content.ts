/* ------------------------------------------------------------------ */
/* Content strings (kept out of JSX to avoid brace-escaping noise).   */
/* ------------------------------------------------------------------ */

export const quickstartCli = `# Log in once, then reuse the printed session token
export TOKEN=$(node apps/cli/linkedin-posts.mjs --base http://localhost:8787 \\
  login --password "$APP_PASSWORD" | jq -r .token)

# Schedule one inline post
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --token "$TOKEN" \\
  add --markdown "# Hello world" --at "2026-12-01T09:00:00Z"

# Schedule every post in a Markdown file (per-post frontmatter carries the time)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --token "$TOKEN" add week.md

# Or let the CLI log in for you on every call
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list`;

export const quickstartCurl = `# 1. Exchange the operator password for a session token
curl -X POST http://localhost:8787/api/auth/login \\
  -H 'Content-Type: application/json' \\
  -d '{"password":"YOUR_APP_PASSWORD"}'

# 2. Post with the agent token (or with the session token in place of it)
curl -X POST http://localhost:8787/api/agent/posts \\
  -H 'Content-Type: application/json' \\
  -H 'Authorization: Bearer YOUR_AGENT_TOKEN' \\
  -d '{"posts":[{"markdown":"# Hello\\n\\n- one\\n- two","scheduled_at":"2026-12-01T10:00:00Z"}]}'`;

export const loginReq = `{ "password": "YOUR_APP_PASSWORD" }`;

export const loginRes = `{
  "token": "eyJzdWIiOiJvd25lciIsImlhdCI6MTczNTY4MDAwMCwiZXhwIjoxNzM4Mjc2MDAwfQ.9m…",
  "token_type": "Bearer",
  "expires_at": "2026-01-30T12:00:00.000Z",
  "expires_in": 2592000
}`;

export const mdExample = `---
scheduled_at: 2026-12-01T09:00:00Z
title: Optional extra fields are ignored at publish time
first_comment: The link is in the comments: https://example.com/docs
---
# Launch post

**Bold** becomes plain text, and a link [docs](https://example.com/docs) becomes the URL.

Attach one image by referencing its URL: ![screenshot](https://example.com/hero.png)

- first bullet
- second bullet

#tag and @FirstName pass through unchanged.

---
scheduled_at: 2026-12-03T09:00:00Z
image: https://example.com/followup.png
---
# Follow-up post

> A quote loses its marker and keeps the text.

1. ordered
2. list`;

export const postsCreateReq = `{
  "posts": [
    {
      "markdown": "# Hello\\n\\n- one",
      "scheduled_at": "2026-12-01T10:00:00Z",
      "first_comment": "The link: https://example.com/a"
    },
    { "markdown": "Follow-up image post", "scheduled_at": "2026-12-02T10:00:00Z", "image_url": "https://example.com/followup.png" }
  ]
}`;

export const postsCreateSingleReq = `{
  "markdown": "# Hello",
  "scheduled_at": "2026-12-01T10:00:00Z"
}`;

export const postsCreateRes = `{
  "posts": [
    {
      "id": "9f6d0c3e-…",
      "markdown": "# Hello\\n\\n- one",
      "rendered_text": "Hello\\n\\n• one",
      "char_count": 12,
      "has_link_card": false,
      "link_url": null,
      "image_url": null,
      "image_r2_key": null,
      "linkedin_asset_urn": null,
      "author_urn": "urn:li:person:abc123",
      "scheduled_at": "2026-12-01T10:00:00.000Z",
      "status": "PENDING",
      "publish_attempts": 0,
      "next_attempt_at": null,
      "linkedin_post_id": null,
      "linkedin_post_urn": null,
      "error_log": null,
      "posted_at": null,
      "first_comment": "The link: https://example.com/a",
      "first_comment_text": "The link: https://example.com/a",
      "first_comment_status": null,
      "first_comment_error": null,
      "first_comment_id": null,
      "first_comment_posted_at": null,
      "created_at": "2026-11-28T12:00:00.000Z",
      "updated_at": "2026-11-28T12:00:00.000Z"
    }
  ],
  "errors": []
}`;

export const parseReq = `{ "content": "<markdown file contents>" }`;

export const parseRes = `{
  "posts": [
    {
      "markdown": "# Launch post\\n\\n…",
      "scheduled_at": "2026-12-01T09:00:00Z",
      "rendered_text": "Launch post\\n\\n…",
      "char_count": 120,
      "has_link_card": true,
      "link_url": "https://example.com/docs",
      "images": [ { "url": "https://example.com/hero.png" } ],
      "image_url": "https://example.com/hero.png",
      "frontmatter_image": null,
      "image_error": null,
      "too_long": false,
      "first_comment": "The link: https://example.com/a",
      "first_comment_text": "The link: https://example.com/a",
      "first_comment_too_long": false,
      "frontmatter": { "scheduled_at": "2026-12-01T09:00:00Z", "title": "…" }
    }
  ],
  "warnings": []
}`;

export const uploadReq = `{
  "content": "<markdown file contents>",
  "default_scheduled_at": "2026-12-01T09:00:00Z"
}`;

export const uploadRes = `{
  "posts": [ { "…": "full Post object, as in POST /api/posts" } ],
  "errors": [],
  "warnings": []
}`;

export const agentPostsReq = `{
  "posts": [
    { "markdown": "# Hello", "scheduled_at": "2026-12-01T10:00:00Z" }
  ]
}`;

export const getPostsRes = `{ "posts": [ { "…": "full Post object" } ] }`;

export const patchReq = `{ "markdown": "# New text", "scheduled_at": "2026-12-02T10:00:00Z", "image_url": null }`;

export const patchRes = `{ "post": { "…": "full Post object" } }`;

export const deleteRes = `{ "ok": true }`;

export const statsRes = `{
  "pending": 3,
  "posting": 0,
  "posted": 12,
  "failed": 0,
  "auth_needed": 0,
  "posted_today": 2,
  "daily_cap": 5
}`;

export const cliHelp = `Usage: linkedin-posts --base <url> <login|list|status|parse|add|remove> ...`;

export const cliStatus = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" status`;

export const cliList = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list --status PENDING`;

export const cliParse = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" parse posts.md`;

export const cliAddFile = `# Use each post's frontmatter scheduled_at (default_scheduled_at is null)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" add week.md

# Or override: apply --at to every post that has no frontmatter scheduled_at
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" \\
  add week.md --at "2026-12-01T09:00:00Z"

# Agents can upload files with AGENT_TOKEN instead (uses /api/agent/posts/upload)
AGENT_TOKEN=YOUR_AGENT_TOKEN node apps/cli/linkedin-posts.mjs --base http://localhost:8787 add week.md`;

export const cliAddMarkdown = `# --markdown mode requires --at
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" \\
  add --markdown "# Hello world" --at "2026-12-01T09:00:00Z"`;

export const cliRemove = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" remove <post-id>`;

export const authNote = `# The browser session token works on every non-public route:
curl -X POST http://localhost:8787/api/posts \\
  -H 'Content-Type: application/json' \\
  -H "Authorization: Bearer $TOKEN" \\
  -d '{"posts":[{"markdown":"# Hello","scheduled_at":"2026-12-01T10:00:00Z"}]}'

# AGENT_TOKEN is accepted on /api/agent/* only:
curl -X POST http://localhost:8787/api/agent/posts \\
  -H 'Content-Type: application/json' \\
  -H 'Authorization: Bearer YOUR_AGENT_TOKEN' \\
  -d '{"posts":[{"markdown":"# Hello","scheduled_at":"2026-12-01T10:00:00Z"}]}'

# Same, via the CLI (agent routes => add only):
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --agent-token YOUR_AGENT_TOKEN \\
  add --markdown "# Hello" --at "2026-12-01T09:00:00Z"`;

export const workedFile = `---
scheduled_at: 2026-12-07T09:00:00Z
---
# Monday: the agent entry point

POST /api/agent/posts accepts one or many posts in a single JSON body.

- each post needs markdown plus an ISO scheduled_at
- posts land in the queue as PENDING

---
scheduled_at: 2026-12-09T09:00:00Z
---
# Wednesday: markdown becomes plain text

LinkedIn bodies are plain text, so the renderer is lossy:

- headings become plain lines
- bullets use a leading dash
- a single URL becomes a link card

---
scheduled_at: 2026-12-11T09:00:00Z
---
# Friday: verify the queue

Before the weekend, confirm everything is PENDING and correctly ordered.`;

export const workedSteps = `# 1. Schedule the whole file (frontmatter supplies each time)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" add week.md

# 2. Verify the queue
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list

# 3. Check the aggregate numbers
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" status`;

/* ------------------------------------------------------------------ */
/* Reference data                                                      */
/* ------------------------------------------------------------------ */

export interface EndpointRow {
  method: string;
  path: string;
  purpose: string;
  auth: 'Public' | 'Session' | 'Agent token';
}

export const endpoints: EndpointRow[] = [
  { method: 'GET', path: '/health', purpose: 'Health check.', auth: 'Public' },
  { method: 'GET', path: '/', purpose: 'API index (lists the top-level endpoint groups).', auth: 'Public' },
  { method: 'POST', path: '/api/auth/login', purpose: 'Operator login: password -> session token.', auth: 'Public' },
  { method: 'GET', path: '/api/auth/login', purpose: 'Start LinkedIn OAuth (302 redirect to LinkedIn).', auth: 'Public' },
  { method: 'GET', path: '/api/auth/callback', purpose: 'LinkedIn OAuth callback (302 redirect back to the web app).', auth: 'Public' },
  { method: 'POST', path: '/api/auth/logout', purpose: 'Acknowledge logout (tokens are stateless; the client drops it).', auth: 'Session' },
  { method: 'GET', path: '/api/auth/status', purpose: 'LinkedIn connection status (connected, person_urn, expiry).', auth: 'Session' },
  { method: 'POST', path: '/api/auth/disconnect', purpose: 'Clear the stored LinkedIn token.', auth: 'Session' },
  { method: 'GET', path: '/api/posts', purpose: 'List posts (optional ?status=PENDING|POSTING|POSTED|FAILED|AUTH_NEEDED).', auth: 'Session' },
  { method: 'GET', path: '/api/posts/:id', purpose: 'Get a single post.', auth: 'Session' },
  { method: 'POST', path: '/api/posts', purpose: 'Create one or many posts from JSON.', auth: 'Session' },
  { method: 'POST', path: '/api/posts/parse', purpose: 'Parse a Markdown file and return rendered previews (no save).', auth: 'Session' },
  { method: 'POST', path: '/api/posts/upload', purpose: 'Parse a Markdown file and create the posts.', auth: 'Session' },
  { method: 'PATCH', path: '/api/posts/:id', purpose: 'Update markdown, first_comment, scheduled_at and/or image_url (rejects POSTED posts, 409).', auth: 'Session' },
  { method: 'DELETE', path: '/api/posts/:id', purpose: 'Delete a post (rejects POSTED posts, 409).', auth: 'Session' },
  { method: 'GET', path: '/api/stats', purpose: 'Queue stats: pending/posting/posted/failed/auth_needed + daily cap.', auth: 'Session' },
  { method: 'GET', path: '/api/settings', purpose: 'Read user settings.', auth: 'Session' },
  { method: 'PUT', path: '/api/settings', purpose: 'Update user settings.', auth: 'Session' },
  { method: 'POST', path: '/api/ai', purpose: 'AI draft/rewrite/shorten/tone/hook.', auth: 'Session' },
  { method: 'POST', path: '/api/agent/posts', purpose: 'Create posts — the agent/CLI entry point.', auth: 'Agent token' },
  { method: 'POST', path: '/api/agent/posts/upload', purpose: 'Parse a Markdown file and create the posts (agent entry point).', auth: 'Agent token' },
  { method: 'POST', path: '/api/debug/run-scheduler', purpose: 'Run the scheduler now (session-gated; 404 unless ENABLE_DEBUG_SCHEDULER="true").', auth: 'Session' },
];

export interface CliCommand {
  command: string;
  purpose: string;
  endpoint: string;
}

export const cliCommands: CliCommand[] = [
  { command: 'login', purpose: 'Print a session token for the operator password.', endpoint: 'POST /api/auth/login' },
  { command: 'status', purpose: 'Print aggregate queue stats as JSON.', endpoint: 'GET /api/stats' },
  { command: 'list [--status S]', purpose: 'Print one line per post (id, status, time, text).', endpoint: 'GET /api/posts[?status=]' },
  { command: 'parse <file>', purpose: 'Render a Markdown file to previews without saving.', endpoint: 'POST /api/posts/parse' },
  { command: 'add <file> [--at ISO]', purpose: 'Upload a Markdown file and create its posts.', endpoint: 'POST /api/posts/upload · /api/agent/posts/upload' },
  { command: 'add --markdown <text> --at ISO', purpose: 'Create a single post from inline Markdown.', endpoint: 'POST /api/posts · /api/agent/posts' },
  { command: 'remove <id>', purpose: 'Delete a post.', endpoint: 'DELETE /api/posts/:id' },
];

export const cliFlags = [
  ['--base <url>', 'Worker base URL.', 'http://localhost:8787'],
  ['--password <pw>', 'Operator password (APP_PASSWORD). The CLI logs in and reuses the session token.', 'LINKEDIN_POSTER_PASSWORD'],
  ['--token <token>', 'Existing session token, sent as Authorization: Bearer.', 'LINKEDIN_POSTER_TOKEN'],
  ['--agent-token <tok>', 'AGENT_TOKEN; `add` then uses the /api/agent/* routes.', 'AGENT_TOKEN'],
  ['--at <iso>', 'Default scheduled_at for `add` (file mode); required for `add --markdown`.', 'unset'],
  ['--status <s>', 'Filter for `list` (PENDING/POSTING/POSTED/FAILED/AUTH_NEEDED).', 'unset'],
  ['--markdown <text>', 'Inline Markdown for `add` instead of a file.', 'unset'],
] as const;
