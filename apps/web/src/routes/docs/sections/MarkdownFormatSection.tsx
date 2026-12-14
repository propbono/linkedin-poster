import { Section, Code, P, H3 } from '../primitives';
import {
  mdExample,
} from '../content';

export function MarkdownFormatSection() {
  return (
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
  );
}
