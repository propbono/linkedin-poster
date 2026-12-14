import { Section, Code, P, H3 } from '../primitives';
import {
  loginReq,
  loginRes,
  postsCreateReq,
  postsCreateSingleReq,
  postsCreateRes,
  parseReq,
  parseRes,
  uploadReq,
  uploadRes,
  agentPostsReq,
  getPostsRes,
  patchReq,
  patchRes,
  deleteRes,
  statsRes,
  endpoints,
} from '../content';

export function ApiReferenceSection() {
  return (
      <Section title="3. HTTP API reference">
        <P>
          Every route (defined in <code>apps/worker/src/routes/*.ts</code>, mounted by <code>apps/worker/src/index.ts</code>) with its credential tier. The gate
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
  );
}
