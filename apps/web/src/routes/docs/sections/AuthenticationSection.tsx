import { Section, Code, P, H3 } from '../primitives';
import {
  authNote,
} from '../content';

export function AuthenticationSection() {
  return (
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
  );
}
