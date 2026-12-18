import { renderMarkdown, LINKEDIN_MAX_CHARS } from '@linkedin-poster/render';
import { PostPreviewCard } from './PostPreviewCard';

/**
 * LinkedIn-style preview of what will be sent, using the same card as the
 * dashboard's post list. The exact text is `renderMarkdown(markdown).text`
 * (preview == posted payload); the card shows the single image attachment
 * (the `feedshare-image` path) or the link card, plus the first comment.
 *
 * Operational notes (image URL, char count, over-limit, dropped link,
 * multi-image error) stay as small notes beside/under the card so nothing in
 * the Markdown disappears silently. Alt text is not previewed as a caption
 * because LinkedIn's image path has no reliable alt-text field.
 */
export function Preview({
  markdown,
  imageUrl,
  authorName,
  status = 'PENDING',
  scheduledAt,
  firstComment,
}: {
  markdown: string;
  imageUrl?: string | null;
  authorName?: string | null;
  status?: 'PENDING' | 'POSTED' | 'FAILED' | 'AUTH_NEEDED';
  scheduledAt?: string | null;
  firstComment?: string | null;
}) {
  const rendered = renderMarkdown(markdown);
  const over = rendered.char_count > LINKEDIN_MAX_CHARS;
  const image = rendered.images[0] ?? (imageUrl ? { url: imageUrl } : undefined);
  const extraImages = rendered.images.length - 1;
  const hasImage = image !== undefined;
  const hasLinkCard = !hasImage && rendered.has_link_card;
  const linkUrl = hasImage ? null : rendered.link_url;
  const droppedLinkUrl = hasImage
    ? (rendered.link_url ?? rendered.dropped_link_url)
    : rendered.dropped_link_url;

  return (
    <div>
      <PostPreviewCard
        authorName={authorName}
        text={rendered.text}
        placeholder="Nothing to preview yet — the exact plain text LinkedIn will receive appears here."
        imageUrl={image?.url}
        hasLinkCard={hasLinkCard}
        linkUrl={linkUrl}
        status={status}
        scheduledAt={scheduledAt}
        firstComment={firstComment}
      />

      {image && (
        <div className="hint" style={{ marginTop: 8 }}>
          Image attachment: <code className="attachment-url">{image.url}</code>. Attached by
          LinkedIn's image share — LinkedIn does not receive alt text on this path.
        </div>
      )}

      {extraImages > 0 && (
        <div className="error-text" style={{ marginTop: 8 }}>
          {rendered.images.length} image references found — LinkedIn takes one image per post, so
          this post will be rejected. Remove all but one.
        </div>
      )}

      {droppedLinkUrl && (
        <div className="hint" style={{ marginTop: 8 }}>
          Link card dropped: <code>{droppedLinkUrl}</code>. A post shows either a link
          card or an image, and the image wins.
        </div>
      )}

      <div className={`char-count ${over ? 'over' : ''}`}>
        {rendered.char_count} / {LINKEDIN_MAX_CHARS} characters
        {over ? ' — over the LinkedIn limit' : ''}
        {hasLinkCard ? ' · link card: ' + linkUrl : ''}
      </div>
    </div>
  );
}
