/**
 * Documentation page: how CLI users and external AI agents compose and schedule
 * posts via the HTTP API and the CLI. Every endpoint, field, and command shown
 * here is verified against the actual worker/CLI source — no invented routes.
 */

function Section(props: { id?: string; title: string; children: React.ReactNode }) {
  return (
    <section className="card" id={props.id}>
      <h2>{props.title}</h2>
      {props.children}
    </section>
  );
}

function Code(props: { children: string }) {
  return (
    <pre>
      <code>{props.children}</code>
    </pre>
  );
}

function P(props: { className?: string; children: React.ReactNode }) {
  return <p className={props.className}>{props.children}</p>;
}

function H3(props: { children: React.ReactNode }) {
  return <h3>{props.children}</h3>;
}

/* ------------------------------------------------------------------ */
/* Content strings (kept out of JSX to avoid brace-escaping noise).   */
/* ------------------------------------------------------------------ */

const quickstartCli = `# Log in once, then reuse the printed session token
export TOKEN=$(node apps/cli/linkedin-posts.mjs --base http://localhost:8787 \\
  login --password "$APP_PASSWORD" | jq -r .token)

# Schedule one inline post
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --token "$TOKEN" \\
  add --markdown "# Hello world" --at "2026-12-01T09:00:00Z"

# Schedule every post in a Markdown file (per-post frontmatter carries the time)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --token "$TOKEN" add week.md

# Or let the CLI log in for you on every call
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list`;

const quickstartCurl = `# 1. Exchange the operator password for a session token
curl -X POST http://localhost:8787/api/auth/login \\
  -H 'Content-Type: application/json' \\
  -d '{"password":"YOUR_APP_PASSWORD"}'

# 2. Post with the agent token (or with the session token in place of it)
curl -X POST http://localhost:8787/api/agent/posts \\
  -H 'Content-Type: application/json' \\
  -H 'Authorization: Bearer YOUR_AGENT_TOKEN' \\
  -d '{"posts":[{"markdown":"# Hello\\n\\n- one\\n- two","scheduled_at":"2026-12-01T10:00:00Z"}]}'`;

const loginReq = `{ "password": "YOUR_APP_PASSWORD" }`;

const loginRes = `{
  "token": "eyJzdWIiOiJvd25lciIsImlhdCI6MTczNTY4MDAwMCwiZXhwIjoxNzM4Mjc2MDAwfQ.9m…",
  "token_type": "Bearer",
  "expires_at": "2026-01-30T12:00:00.000Z",
  "expires_in": 2592000
}`;

const mdExample = `---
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

const postsCreateReq = `{
  "posts": [
    {
      "markdown": "# Hello\\n\\n- one",
      "scheduled_at": "2026-12-01T10:00:00Z",
      "first_comment": "The link: https://example.com/a"
    },
    { "markdown": "Follow-up image post", "scheduled_at": "2026-12-02T10:00:00Z", "image_url": "https://example.com/followup.png" }
  ]
}`;

const postsCreateSingleReq = `{
  "markdown": "# Hello",
  "scheduled_at": "2026-12-01T10:00:00Z"
}`;

const postsCreateRes = `{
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

const parseReq = `{ "content": "<markdown file contents>" }`;

const parseRes = `{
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

const uploadReq = `{
  "content": "<markdown file contents>",
  "default_scheduled_at": "2026-12-01T09:00:00Z"
}`;

const uploadRes = `{
  "posts": [ { "…": "full Post object, as in POST /api/posts" } ],
  "errors": [],
  "warnings": []
}`;

const agentPostsReq = `{
  "posts": [
    { "markdown": "# Hello", "scheduled_at": "2026-12-01T10:00:00Z" }
  ]
}`;

const getPostsRes = `{ "posts": [ { "…": "full Post object" } ] }`;

const patchReq = `{ "markdown": "# New text", "scheduled_at": "2026-12-02T10:00:00Z", "image_url": null }`;

const patchRes = `{ "post": { "…": "full Post object" } }`;

const deleteRes = `{ "ok": true }`;

const statsRes = `{
  "pending": 3,
  "posting": 0,
  "posted": 12,
  "failed": 0,
  "auth_needed": 0,
  "posted_today": 2,
  "daily_cap": 5
}`;

const cliHelp = `Usage: linkedin-posts --base <url> <login|list|status|parse|add|remove> ...`;

const cliStatus = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" status`;

const cliList = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list --status PENDING`;

const cliParse = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" parse posts.md`;

const cliAddFile = `# Use each post's frontmatter scheduled_at (default_scheduled_at is null)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" add week.md

# Or override: apply --at to every post that has no frontmatter scheduled_at
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" \\
  add week.md --at "2026-12-01T09:00:00Z"

# Agents can upload files with AGENT_TOKEN instead (uses /api/agent/posts/upload)
AGENT_TOKEN=YOUR_AGENT_TOKEN node apps/cli/linkedin-posts.mjs --base http://localhost:8787 add week.md`;

const cliAddMarkdown = `# --markdown mode requires --at
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" \\
  add --markdown "# Hello world" --at "2026-12-01T09:00:00Z"`;

const cliRemove = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" remove <post-id>`;

const authNote = `# The browser session token works on every non-public route:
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

const workedFile = `---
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

const workedSteps = `# 1. Schedule the whole file (frontmatter supplies each time)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" add week.md

# 2. Verify the queue
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" list

# 3. Check the aggregate numbers
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --password "$APP_PASSWORD" status`;

/* ------------------------------------------------------------------ */
/* Reference data                                                      */
/* ------------------------------------------------------------------ */

interface EndpointRow {
  method: string;
  path: string;
  purpose: string;
  auth: 'Public' | 'Session' | 'Agent token';
}

const endpoints: EndpointRow[] = [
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

interface CliCommand {
  command: string;
  purpose: string;
  endpoint: string;
}

const cliCommands: CliCommand[] = [
  { command: 'login', purpose: 'Print a session token for the operator password.', endpoint: 'POST /api/auth/login' },
  { command: 'status', purpose: 'Print aggregate queue stats as JSON.', endpoint: 'GET /api/stats' },
  { command: 'list [--status S]', purpose: 'Print one line per post (id, status, time, text).', endpoint: 'GET /api/posts[?status=]' },
  { command: 'parse <file>', purpose: 'Render a Markdown file to previews without saving.', endpoint: 'POST /api/posts/parse' },
  { command: 'add <file> [--at ISO]', purpose: 'Upload a Markdown file and create its posts.', endpoint: 'POST /api/posts/upload · /api/agent/posts/upload' },
  { command: 'add --markdown <text> --at ISO', purpose: 'Create a single post from inline Markdown.', endpoint: 'POST /api/posts · /api/agent/posts' },
  { command: 'remove <id>', purpose: 'Delete a post.', endpoint: 'DELETE /api/posts/:id' },
];

const cliFlags = [
  ['--base <url>', 'Worker base URL.', 'http://localhost:8787'],
  ['--password <pw>', 'Operator password (APP_PASSWORD). The CLI logs in and reuses the session token.', 'LINKEDIN_POSTER_PASSWORD'],
  ['--token <token>', 'Existing session token, sent as Authorization: Bearer.', 'LINKEDIN_POSTER_TOKEN'],
  ['--agent-token <tok>', 'AGENT_TOKEN; `add` then uses the /api/agent/* routes.', 'AGENT_TOKEN'],
  ['--at <iso>', 'Default scheduled_at for `add` (file mode); required for `add --markdown`.', 'unset'],
  ['--status <s>', 'Filter for `list` (PENDING/POSTING/POSTED/FAILED/AUTH_NEEDED).', 'unset'],
  ['--markdown <text>', 'Inline Markdown for `add` instead of a file.', 'unset'],
] as const;

/* ------------------------------------------------------------------ */

export function Docs() {
  return (
    <div className="docs">
      <h1>API &amp; CLI reference</h1>
      <p className="hint">
        This page documents the worker HTTP API and the CLI exactly as implemented. Local worker
        default: <code>http://localhost:8787</code>. The web app proxies <code>/api</code> to the
        worker in dev.
      </p>

      <Section title="1. Quickstart for agents">
        <P>
          The fastest way to schedule posts is the <code>POST /api/agent/posts</code> endpoint (or
          the CLI <code>add</code> command, which wraps <code>/api/posts</code> and{' '}
          <code>/api/posts/upload</code> with your session token, or{' '}
          <code>/api/agent/posts[/upload]</code> with <code>AGENT_TOKEN</code>). Posts land in the
          queue as <code>PENDING</code> and are published by the worker cron once{' '}
          <code>scheduled_at</code> arrives.
        </P>

        <H3>CLI</H3>
        <Code>{quickstartCli}</Code>

        <H3>HTTP</H3>
        <P>
          Every non-public route needs <code>Authorization: Bearer</code> — either the session
          token from <code>POST /api/auth/login</code> or, on <code>/api/agent/*</code> only,{' '}
          <code>AGENT_TOKEN</code>. See section 5.
        </P>
        <Code>{quickstartCurl}</Code>

        <P className="hint">
          Both <code>/api/posts</code> and <code>/api/agent/posts</code> accept the same body shapes:{' '}
          an array under <code>posts</code>, or a single <code>{'{ markdown, scheduled_at }'}</code>{' '}
          shortcut. A top-level <code>default_scheduled_at</code> fills in any item missing its own{' '}
          <code>scheduled_at</code>. Each item may also carry <code>first_comment</code> (Markdown
          for one comment posted under the share).
        </P>
      </Section>

      <Section title="2. Markdown post format">
        <P>
          One file = one or many posts. Posts are separated by a horizontal rule (<code>---</code>{' '}
          on its own line). Each section may open with a YAML frontmatter block (<code>--- … ---</code>).
          A <code>---</code> line meant as body text must be escaped as <code>\---</code>; without
          that it splits the post (the parser warns when a split looks accidental, e.g. a leading{' '}
          <code>---</code> with no closing fence or a <code>---</code> block holding non-metadata
          text).
        </P>
        <Code>{mdExample}</Code>

        <H3>Frontmatter</H3>
        <ul>
          <li>
            <code>scheduled_at</code> — ISO timestamp (e.g. <code>2026-12-01T09:00:00Z</code>). Also
            accepted under the aliases <code>scheduledAt</code>, <code>schedule_at</code>,{' '}
            <code>schedule</code>, and <code>when</code>.
          </li>
          <li>
            <code>image</code> — absolute <code>http(s)</code> URL of the single image to attach
            (aliases <code>image_url</code>, <code>imageUrl</code>, <code>picture</code>). An image
            written in the body as <code>![alt](url)</code> is equivalent; set only one of the two.
          </li>
          <li>
            <code>scheduled_at</code> is stored as a millisecond-precision UTC ISO timestamp
            (<code>…:00.000Z</code>). Offsets (<code>±HH:MM</code>) are converted to UTC;
            <code>"YYYY-MM-DD HH:MM"</code> is treated as UTC; a date-only value
            (<code>YYYY-MM-DD</code>) is treated as midnight UTC.
          </li>
          <li>
            <code>first_comment</code> — optional Markdown for one comment published
            under the post right after it goes live (alias <code>firstComment</code>).
            It is a single-line value; write <code>\n</code> for a line break. Rendered by the same renderer as the body (so the preview is
            exact) and capped at LinkedIn's 1,250-character comment limit.
          </li>
          <li>
            Any other <code>key: value</code> lines are parsed and returned by{' '}
            <code>/api/posts/parse</code>, but only <code>scheduled_at</code> and{' '}
            <code>first_comment</code> affect what is posted.
          </li>
        </ul>

        <H3>Rendering rules</H3>
        <ul>
          <li><code># Heading</code> (1–6 <code>#</code>) → heading text on its own line.</li>
          <li><code>**bold**</code> / <code>__bold__</code> / <code>*italic*</code> / <code>_italic_</code> / <code>~~strike~~</code> → literal text, markers stripped.</li>
          <li><code>- item</code> / <code>* item</code> / <code>+ item</code> → <code>• item</code>.</li>
          <li><code>1. item</code> / <code>1) item</code> → <code>1. item</code> (number preserved).</li>
          <li><code>[text](url)</code> → the URL as plain text.</li>
          <li><code>![alt](url)</code> → an image attachment (not text). The image URL is downloaded by the worker, stored in R2 and uploaded to LinkedIn. Alt text is not sent: LinkedIn's image-share path has no reliable alt-text field.</li>
          <li><code>&lt;https://…&gt;</code> autolinks and bare URLs → the URL as plain text.</li>
          <li><code>#tag</code> / <code>@Name</code> → verbatim (hashtags / mentions).</li>
          <li><code>&gt; quote</code> → quote text, marker stripped.</li>
          <li>inline code and fenced code → literal code text.</li>
        </ul>
        <P>
          Exactly one URL in a post makes it a link card (<code>has_link_card: true</code>, with{' '}
          <code>link_url</code> set). LinkedIn documents a 3,000-character cap but not its exact
          counting rule, so length is counted conservatively in UTF-16 code units and capped at
          2,950 (<code>LINKEDIN_MAX_CHARS</code>) to keep a safety margin. Oversized posts are
          rejected with an error on create/upload.
        </P>

        <H3>First comment</H3>
        <P>
          A link in the post body can suppress its reach, so put the link in the first comment
          instead. Set it per post in the composer (“First comment”), in frontmatter
          (<code>first_comment:</code>), or as <code>first_comment</code> on{' '}
          <code>POST /api/posts</code>, <code>POST /api/agent/posts</code> and{' '}
          <code>PATCH /api/posts/:id</code> (send <code>null</code> to clear it).
        </P>
        <P>
          The post publishes first and is marked <code>POSTED</code>; only then is{' '}
          <code>POST /v2/socialActions/{'{postUrn}'}/comments</code> called with the URN from the
          share response, <code>{'{ actor, object, message: { text } }'}</code>. Comment outcome is
          stored separately from the publish outcome (<code>first_comment_status</code> /{' '}
          <code>first_comment_error</code>), so a failed comment never marks the post failed and
          never triggers a republish — the error is shown on the post.
        </P>

        <H3>Images</H3>
        <ul>
          <li>
            A post may attach <strong>one</strong> image. Two or more references are rejected with
            an error rather than silently dropped.
          </li>
          <li>
            The image URL must be absolute <code>http(s)</code> and serve a JPG, PNG or GIF
            (16 MiB limit). The worker downloads it at publish time and stores the binary in the
            R2 <code>MEDIA</code> bucket — binaries are never stored in D1. D1 keeps the URL, the R2
            key (<code>image_r2_key</code>) and the LinkedIn asset URN (<code>linkedin_asset_urn</code>).
          </li>
          <li>
            <strong>A post shows either an image or a link card, never both.</strong>{' '}
            <code>shareContent</code> cannot carry a link card and media at once, so when a post has
            an image the link card is dropped and the renderer reports the discarded URL as{' '}
            <code>dropped_link_url</code>; the composer preview shows the same note.
          </li>
          <li>
            Publishing an image is three LinkedIn calls (register upload, upload the binary, create
            the share with <code>shareMedia</code>). A permanent failure (unsupported image,
            missing <code>MEDIA</code> binding, a permanent 4xx) marks the post <code>FAILED</code>{' '}
            with the failing step in <code>error_log</code>; transient failures (network, timeout,{' '}
            <code>429</code>/<code>5xx</code>) are retried with a backoff, and a <code>401</code>/
            <code>403</code> parks it in <code>AUTH_NEEDED</code>. The post is never marked{' '}
            <code>POSTED</code> until the share succeeds. Unsupported: video, documents/carousels,
            AI images, resizing.
          </li>
        </ul>
      </Section>

      <Section title="3. HTTP API reference">
        <P>
          Every route in <code>apps/worker/src/index.ts</code> with its credential tier. The gate
          lives in <code>apps/worker/src/gate.ts</code>; see section 5.
        </P>
        <table>
          <thead>
            <tr>
              <th>Method</th>
              <th>Path</th>
              <th>Purpose</th>
              <th>Auth</th>
            </tr>
          </thead>
          <tbody>
            {endpoints.map((e) => (
              <tr key={`${e.method} ${e.path}`}>
                <td><code>{e.method}</code></td>
                <td><code>{e.path}</code></td>
                <td>{e.purpose}</td>
                <td className={e.auth === 'Public' ? 'badge-no' : 'badge-yes'}>{e.auth}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">
          “Session” = <code>Authorization: Bearer &lt;session token&gt;</code>; “Agent token” ={' '}
          <code>Authorization: Bearer &lt;AGENT_TOKEN&gt;</code>.
        </p>

        <H3>POST /api/auth/login</H3>
        <P>
          Exchange the operator password (<code>APP_PASSWORD</code>) for a stateless session token.
          Public, throttled after 5 failed attempts per IP per 15 minutes (<code>429</code> +{' '}
          <code>Retry-After</code>, checked before the password comparison). The counter is durable
          in D1 ({' '}
          <code>login_attempts</code>); if it cannot be read the login is refused with{' '}
          <code>503 throttle_unavailable</code>.
        </P>
        <P>Request:</P>
        <Code>{loginReq}</Code>
        <P>Response (401 for a wrong password, 503 when the worker has no gate secrets):</P>
        <Code>{loginRes}</Code>

        <H3>POST /api/posts</H3>
        <P>Create one or many posts. Accepts an array or the single-post shortcut.</P>
        <P>Request:</P>
        <Code>{postsCreateReq}</Code>
        <P>Single-post shortcut:</P>
        <Code>{postsCreateSingleReq}</Code>
        <P className="hint">
          Each post may also carry an optional <code>image_url</code> (absolute <code>http(s)</code>{' '}
          URL) to attach an image when the Markdown body has no <code>![alt](url)</code>{' '}
          reference. A body image reference plus an explicit <code>image_url</code> is rejected
          as ambiguous — a post attaches one image.
        </P>
        <P>Response (200 when at least one post was created, 400 if none):</P>
        <Code>{postsCreateRes}</Code>

        <H3>POST /api/posts/parse</H3>
        <P>Parse a Markdown file and return rendered previews without saving anything.</P>
        <P>Request:</P>
        <Code>{parseReq}</Code>
        <P>Response:</P>
        <Code>{parseRes}</Code>

        <H3>POST /api/posts/upload</H3>
        <P>Parse a Markdown file and create the posts it contains.</P>
        <P>Request:</P>
        <Code>{uploadReq}</Code>
        <P>Response (200 when at least one post was created, 400 if none):</P>
        <Code>{uploadRes}</Code>

        <H3>POST /api/agent/posts</H3>
        <P>The agent/CLI entry point — same request/response as <code>POST /api/posts</code>.</P>
        <P>Request:</P>
        <Code>{agentPostsReq}</Code>

        <H3>GET /api/posts</H3>
        <P>List posts, optionally filtered with <code>?status=PENDING|POSTING|POSTED|FAILED|AUTH_NEEDED</code>.</P>
        <P>Response:</P>
        <Code>{getPostsRes}</Code>

        <H3>PATCH /api/posts/:id</H3>
        <P>Update <code>markdown</code>, <code>first_comment</code>, <code>scheduled_at</code> and/or <code>image_url</code> (at least one required).</P>
        <P>
          <code>image_url</code> is optional and may be a string or <code>null</code>. A body image
          reference in the new markdown wins; otherwise an explicit <code>image_url</code> wins
          (<code>null</code> clears it). When markdown introduces no image and no explicit{' '}
          <code>image_url</code> is supplied, the post's existing image is preserved — so a
          schedule-only edit never silently drops an image. A body image plus a differing explicit{' '}
          <code>image_url</code> is rejected as ambiguous.
        </P>
        <P>Request:</P>
        <Code>{patchReq}</Code>
        <P>Response (409 if the post is already POSTED):</P>
        <Code>{patchRes}</Code>

        <H3>DELETE /api/posts/:id</H3>
        <P>Delete a post (409 if the post is already POSTED — they are kept for history).</P>
        <P>Response:</P>
        <Code>{deleteRes}</Code>

        <H3>GET /api/stats</H3>
        <P>Aggregate queue stats.</P>
        <P>Response:</P>
        <Code>{statsRes}</Code>
      </Section>

      <Section title="4. CLI reference">
        <P>
          Zero-dependency Node CLI at <code>apps/cli/linkedin-posts.mjs</code>. Run it as{' '}
          <code>node apps/cli/linkedin-posts.mjs …</code>. Exit code 0 on success, 1 on usage or
          network errors.
        </P>
        <Code>{cliHelp}</Code>

        <table>
          <thead>
            <tr>
              <th>Command</th>
              <th>Purpose</th>
              <th>Underlying endpoint</th>
            </tr>
          </thead>
          <tbody>
            {cliCommands.map((c) => (
              <tr key={c.command}>
                <td><code>{c.command}</code></td>
                <td>{c.purpose}</td>
                <td><code>{c.endpoint}</code></td>
              </tr>
            ))}
          </tbody>
        </table>

        <H3>Flags</H3>
        <table>
          <thead>
            <tr>
              <th>Flag</th>
              <th>Meaning</th>
              <th>Default</th>
            </tr>
          </thead>
          <tbody>
            {cliFlags.map(([flag, meaning, def]) => (
              <tr key={flag}>
                <td><code>{flag}</code></td>
                <td>{meaning}</td>
                <td><code>{def}</code></td>
              </tr>
            ))}
          </tbody>
        </table>

        <H3>Examples</H3>
        <P><code>status</code></P>
        <Code>{cliStatus}</Code>
        <P><code>list</code></P>
        <Code>{cliList}</Code>
        <P><code>parse</code></P>
        <Code>{cliParse}</Code>
        <P><code>add</code> (file mode)</P>
        <Code>{cliAddFile}</Code>
        <P><code>add</code> (inline Markdown mode)</P>
        <Code>{cliAddMarkdown}</Code>
        <P><code>remove</code></P>
        <Code>{cliRemove}</Code>
      </Section>

      <Section title="5. Authentication">
        <P>
          This is a single-operator app with no user accounts and it <strong>fails closed</strong>.
          Three Worker secrets cover it: <code>APP_PASSWORD</code> (browser login),{' '}
          <code>AUTH_SECRET</code> (signs session tokens) and <code>AGENT_TOKEN</code> (CLI /
          agents).
        </P>

        <H3>Public routes (no credential)</H3>
        <ul>
          <li><code>GET /health</code>, <code>GET /</code></li>
          <li><code>POST /api/auth/login</code> — operator password → session token</li>
          <li><code>GET /api/auth/login</code> — start LinkedIn OAuth</li>
          <li><code>GET /api/auth/callback</code> — LinkedIn OAuth callback (<code>state</code> is an HMAC-signed timestamp; the start route writes nothing to D1)</li>
        </ul>
        <P>Everything else under <code>/api/*</code> needs a credential.</P>

        <H3>Session token (browser, and the CLI's non-agent commands)</H3>
        <P>
          <code>POST /api/auth/login</code> returns a stateless token:{' '}
          <code>base64url(payload).base64url(HMAC-SHA256)</code> over{' '}
          <code>{'{ sub: "owner", iat, exp }'}</code>, signed with <code>AUTH_SECRET</code>. The
          default lifetime is 30 days (<code>SESSION_TTL_SECONDS</code> overrides it). Send it as{' '}
          <code>Authorization: Bearer &lt;token&gt;</code>. Expired, tampered or missing tokens get{' '}
          <code>401 {'{ "error": "unauthorized" }'}</code>.
        </P>
        <P className="hint">
          <code>GET /api/auth/status</code> is gated (it exposes the connected LinkedIn name and
          URN), so the web app treats its 401 as “not signed in”.
        </P>

        <H3>AGENT_TOKEN (agents)</H3>
        <P>
          <code>AGENT_TOKEN</code> is accepted on <code>/api/agent/*</code> only —{' '}
          <code>POST /api/agent/posts</code> and <code>POST /api/agent/posts/upload</code>. It is
          rejected everywhere else, and when it is not configured the agent routes reject requests
          too (except in local dev).
        </P>
        <Code>{authNote}</Code>

        <H3>Fail closed &amp; throttling</H3>
        <P>
          If <code>APP_PASSWORD</code> or <code>AUTH_SECRET</code> is missing, gated routes return{' '}
          <code>503 {'{ "error": "auth_not_configured" }'}</code> instead of allowing access -
          the only exception is a local-only dev bypass: <code>ENVIRONMENT=dev</code>, no{' '}
          <code>AUTH_SECRET</code>, a local <code>APP_URL</code> origin <em>and</em> a local request{' '}
          hostname (<code>localhost</code>, <code>127.0.0.1</code>, <code>[::1]</code>), which keeps{' '}
          local <code>pnpm dev</code> open. A public hostname never bypasses. Login failures are
          throttled per IP (5 per 15 minutes →{' '}
          <code>429</code> + <code>Retry-After</code>, durable in D1); in production also add
          Cloudflare WAF rate-limiting rules on <code>POST /api/auth/login</code> and{' '}
          <code>GET /api/auth/login</code>. Connecting fails closed when{' '}
          <code>TOKEN_ENCRYPTION_KEY</code> is missing or shorter than 32 characters, and the
          callback refuses to replace an existing connection with a different LinkedIn member.
        </P>
      </Section>

      <Section title="6. Worked example">
        <P>
          Three posts scheduled across one week, submitted with the CLI, then verified with{' '}
          <code>list</code>.
        </P>
        <P>Save this as <code>week.md</code>:</P>
        <Code>{workedFile}</Code>
        <P>Then:</P>
        <Code>{workedSteps}</Code>
      </Section>
    </div>
  );
}
