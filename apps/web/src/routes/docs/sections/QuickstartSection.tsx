import { Section, Code, P, H3 } from '../primitives';
import {
  quickstartCli,
  quickstartCurl,
} from '../content';

export function QuickstartSection() {
  return (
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
  );
}
