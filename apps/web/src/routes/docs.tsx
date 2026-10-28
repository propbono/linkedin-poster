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

const quickstartCli = `# Schedule one inline post
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 \\
  add --markdown "# Hello world" --at "2026-12-01T09:00:00Z"

# Schedule every post in a Markdown file (per-post frontmatter carries the time)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 add week.md`;

const quickstartCurl = `curl -X POST http://localhost:8787/api/agent/posts \\
  -H 'Content-Type: application/json' \\
  -H 'Authorization: Bearer YOUR_AGENT_TOKEN' \\
  -d '{"posts":[{"markdown":"# Hello\\n\\n- one\\n- two","scheduled_at":"2026-12-01T10:00:00Z"}]}'`;

const mdExample = `---
scheduled_at: 2026-12-01T09:00:00Z
title: Optional extra fields are ignored at publish time
---
# Launch post

**Bold** becomes plain text, and a link [docs](https://example.com/docs) becomes the URL.

- first bullet
- second bullet

#tag and @FirstName pass through unchanged.

---
scheduled_at: 2026-12-03T09:00:00Z
---
# Follow-up post

> A quote loses its marker and keeps the text.

1. ordered
2. list`;

const postsCreateReq = `{
  "posts": [
    { "markdown": "# Hello\\n\\n- one", "scheduled_at": "2026-12-01T10:00:00Z" }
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
      "author_urn": "urn:li:person:abc123",
      "scheduled_at": "2026-12-01T10:00:00Z",
      "status": "PENDING",
      "linkedin_post_id": null,
      "linkedin_post_urn": null,
      "error_log": null,
      "posted_at": null,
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
      "too_long": false,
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

const patchReq = `{ "markdown": "# New text", "scheduled_at": "2026-12-02T10:00:00Z" }`;

const patchRes = `{ "post": { "…": "full Post object" } }`;

const deleteRes = `{ "ok": true }`;

const statsRes = `{
  "pending": 3,
  "posted": 12,
  "failed": 0,
  "auth_needed": 0,
  "posted_today": 2,
  "daily_cap": 5
}`;

const cliHelp = `Usage: linkedin-posts --base <url> <list|status|parse|add|remove> ...`;

const cliStatus = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 status`;

const cliList = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 list
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 list --status PENDING`;

const cliParse = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 parse posts.md`;

const cliAddFile = `# Use each post's frontmatter scheduled_at (default_scheduled_at is null)
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 add week.md

# Or override: apply --at to every post that has no frontmatter scheduled_at
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 add week.md --at "2026-12-01T09:00:00Z"`;

const cliAddMarkdown = `# --markdown mode requires --at
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 \\
  add --markdown "# Hello world" --at "2026-12-01T09:00:00Z"`;

const cliRemove = `node apps/cli/linkedin-posts.mjs --base http://localhost:8787 remove <post-id>`;

const authNote = `# When the worker has AGENT_TOKEN set, the agent endpoint requires it:
curl -X POST http://localhost:8787/api/agent/posts \\
  -H 'Content-Type: application/json' \\
  -H 'Authorization: Bearer YOUR_AGENT_TOKEN' \\
  -d '{"posts":[{"markdown":"# Hello","scheduled_at":"2026-12-01T10:00:00Z"}]}'

# Same, via the CLI:
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 --token YOUR_AGENT_TOKEN \\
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
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 add week.md

# 2. Verify the queue
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 list

# 3. Check the aggregate numbers
node apps/cli/linkedin-posts.mjs --base http://localhost:8787 status`;

/* ------------------------------------------------------------------ */
/* Reference data                                                      */
/* ------------------------------------------------------------------ */

interface EndpointRow {
  method: string;
  path: string;
  purpose: string;
  agentToken: string;
}

const endpoints: EndpointRow[] = [
  { method: 'GET', path: '/health', purpose: 'Health check.', agentToken: 'No' },
  { method: 'GET', path: '/', purpose: 'API index (lists the top-level endpoint groups).', agentToken: 'No' },
  { method: 'GET', path: '/api/auth/status', purpose: 'LinkedIn connection status (connected, person_urn, expiry).', agentToken: 'No' },
  { method: 'GET', path: '/api/auth/login', purpose: 'Start LinkedIn OAuth (302 redirect to LinkedIn).', agentToken: 'No' },
  { method: 'GET', path: '/api/auth/callback', purpose: 'LinkedIn OAuth callback (302 redirect back to the web app).', agentToken: 'No' },
  { method: 'POST', path: '/api/auth/disconnect', purpose: 'Clear the stored LinkedIn token.', agentToken: 'No' },
  { method: 'GET', path: '/api/posts', purpose: 'List posts (optional ?status=PENDING|POSTED|FAILED|AUTH_NEEDED).', agentToken: 'No' },
  { method: 'GET', path: '/api/posts/:id', purpose: 'Get a single post.', agentToken: 'No' },
  { method: 'POST', path: '/api/posts', purpose: 'Create one or many posts from JSON.', agentToken: 'No' },
  { method: 'POST', path: '/api/posts/parse', purpose: 'Parse a Markdown file and return rendered previews (no save).', agentToken: 'No' },
  { method: 'POST', path: '/api/posts/upload', purpose: 'Parse a Markdown file and create the posts.', agentToken: 'No' },
  { method: 'PATCH', path: '/api/posts/:id', purpose: 'Update markdown and/or scheduled_at (rejects POSTED posts, 409).', agentToken: 'No' },
  { method: 'DELETE', path: '/api/posts/:id', purpose: 'Delete a post (rejects POSTED posts, 409).', agentToken: 'No' },
  { method: 'GET', path: '/api/stats', purpose: 'Queue stats: pending/posted/failed/auth_needed + daily cap.', agentToken: 'No' },
  { method: 'GET', path: '/api/settings', purpose: 'Read user settings.', agentToken: 'No' },
  { method: 'PUT', path: '/api/settings', purpose: 'Update user settings.', agentToken: 'No' },
  { method: 'POST', path: '/api/ai', purpose: 'AI draft/rewrite/shorten/tone/hook.', agentToken: 'No' },
  { method: 'POST', path: '/api/agent/posts', purpose: 'Create posts — the agent/CLI entry point.', agentToken: 'Yes *' },
  { method: 'POST', path: '/api/debug/run-scheduler', purpose: 'Run the scheduler now (dev only; 404 outside dev).', agentToken: 'No' },
];

interface CliCommand {
  command: string;
  purpose: string;
  endpoint: string;
}

const cliCommands: CliCommand[] = [
  { command: 'status', purpose: 'Print aggregate queue stats as JSON.', endpoint: 'GET /api/stats' },
  { command: 'list [--status S]', purpose: 'Print one line per post (id, status, time, text).', endpoint: 'GET /api/posts[?status=]' },
  { command: 'parse <file>', purpose: 'Render a Markdown file to previews without saving.', endpoint: 'POST /api/posts/parse' },
  { command: 'add <file> [--at ISO]', purpose: 'Upload a Markdown file and create its posts.', endpoint: 'POST /api/posts/upload' },
  { command: 'add --markdown <text> --at ISO', purpose: 'Create a single post from inline Markdown.', endpoint: 'POST /api/posts' },
  { command: 'remove <id>', purpose: 'Delete a post.', endpoint: 'DELETE /api/posts/:id' },
];

const cliFlags = [
  ['--base <url>', 'Worker base URL.', 'http://localhost:8787'],
  ['--token <token>', 'AGENT_TOKEN bearer value (sent as Authorization header).', 'unset'],
  ['--at <iso>', 'Default scheduled_at for `add` (file mode); required for `add --markdown`.', 'unset'],
  ['--status <s>', 'Filter for `list` (PENDING/POSTED/FAILED/AUTH_NEEDED).', 'unset'],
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
          <code>/api/posts/upload</code>). Posts land in the queue as <code>PENDING</code> and are
          published by the worker cron once <code>scheduled_at</code> arrives.
        </P>

        <H3>CLI</H3>
        <Code>{quickstartCli}</Code>

        <H3>HTTP (agent endpoint)</H3>
        <P>
          Omit the <code>Authorization</code> header if the worker has no <code>AGENT_TOKEN</code>{' '}
          set. See section 5.
        </P>
        <Code>{quickstartCurl}</Code>

        <P className="hint">
          Both <code>/api/posts</code> and <code>/api/agent/posts</code> accept the same body shapes:{' '}
          an array under <code>posts</code>, or a single <code>{'{ markdown, scheduled_at }'}</code>{' '}
          shortcut. A top-level <code>default_scheduled_at</code> fills in any item missing its own{' '}
          <code>scheduled_at</code>.
        </P>
      </Section>

      <Section title="2. Markdown post format">
        <P>
          One file = one or many posts. Posts are separated by a horizontal rule (<code>---</code>{' '}
          on its own line). Each section may open with a YAML frontmatter block (<code>--- … ---</code>).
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
            <code>"YYYY-MM-DD HH:MM"</code> is normalized to <code>"YYYY-MM-DDTHH:MM"</code>; a
            date-only value (<code>YYYY-MM-DD</code>) is treated as midnight UTC.
          </li>
          <li>
            Any other <code>key: value</code> lines are parsed and returned by{' '}
            <code>/api/posts/parse</code>, but only <code>scheduled_at</code> affects scheduling.
          </li>
        </ul>

        <H3>Rendering rules</H3>
        <ul>
          <li><code># Heading</code> (1–6 <code>#</code>) → heading text on its own line.</li>
          <li><code>**bold**</code> / <code>__bold__</code> / <code>*italic*</code> / <code>_italic_</code> / <code>~~strike~~</code> → literal text, markers stripped.</li>
          <li><code>- item</code> / <code>* item</code> / <code>+ item</code> → <code>• item</code>.</li>
          <li><code>1. item</code> / <code>1) item</code> → <code>1. item</code> (number preserved).</li>
          <li><code>[text](url)</code> → the URL as plain text.</li>
          <li><code>![alt](url)</code> → the alt text only (no media upload).</li>
          <li><code>&lt;https://…&gt;</code> autolinks and bare URLs → the URL as plain text.</li>
          <li><code>#tag</code> / <code>@Name</code> → verbatim (hashtags / mentions).</li>
          <li><code>&gt; quote</code> → quote text, marker stripped.</li>
          <li>inline code and fenced code → literal code text.</li>
        </ul>
        <P>
          Exactly one URL in a post makes it a link card (<code>has_link_card: true</code>, with{' '}
          <code>link_url</code> set). The 3,000-character limit (Unicode code points) is enforced on
          create/upload — oversized posts are rejected with an error.
        </P>
      </Section>

      <Section title="3. HTTP API reference">
        <P>
          Every route in <code>apps/worker/src/index.ts</code>. “Agent token” means the endpoint
          requires the <code>AGENT_TOKEN</code> bearer header — and only when the worker has one
          configured (see section 5).
        </P>
        <table>
          <thead>
            <tr>
              <th>Method</th>
              <th>Path</th>
              <th>Purpose</th>
              <th>Agent token</th>
            </tr>
          </thead>
          <tbody>
            {endpoints.map((e) => (
              <tr key={`${e.method} ${e.path}`}>
                <td><code>{e.method}</code></td>
                <td><code>{e.path}</code></td>
                <td>{e.purpose}</td>
                <td className={e.agentToken === 'No' ? 'badge-no' : 'badge-yes'}>{e.agentToken}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">* Required only when the worker has <code>AGENT_TOKEN</code> set.</p>

        <H3>POST /api/posts</H3>
        <P>Create one or many posts. Accepts an array or the single-post shortcut.</P>
        <P>Request:</P>
        <Code>{postsCreateReq}</Code>
        <P>Single-post shortcut:</P>
        <Code>{postsCreateSingleReq}</Code>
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
        <P>List posts, optionally filtered with <code>?status=PENDING|POSTED|FAILED|AUTH_NEEDED</code>.</P>
        <P>Response:</P>
        <Code>{getPostsRes}</Code>

        <H3>PATCH /api/posts/:id</H3>
        <P>Update <code>markdown</code> and/or <code>scheduled_at</code> (at least one required).</P>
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

      <Section title="5. Agent authentication">
        <P>
          <code>AGENT_TOKEN</code> is an optional Worker secret (in <code>.dev.vars</code> locally,
          via <code>wrangler secret put</code> in production). When it is empty/unset, the worker is
          fully open — including <code>/api/agent/posts</code>.
        </P>
        <P>
          When it <em>is</em> set, exactly one route checks it: <code>POST /api/agent/posts</code>{' '}
          requires <code>Authorization: Bearer &lt;AGENT_TOKEN&gt;</code> and otherwise returns{' '}
          <code>401 {'{ "error": "Unauthorized (missing or invalid AGENT_TOKEN)" }'}</code>. All
          other routes — including <code>POST /api/posts</code>, <code>PATCH</code>, and{' '}
          <code>DELETE</code> — are not guarded by <code>AGENT_TOKEN</code> in the current code
          (single-user local app).
        </P>
        <Code>{authNote}</Code>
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
