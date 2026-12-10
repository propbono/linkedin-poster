import { renderMarkdown, LINKEDIN_MAX_CHARS } from '@linkedin-poster/render';

/**
 * Exact-text preview plus the attachments that will be sent.
 *
 * The image block mirrors what the worker will attach (the single image on the
 * `feedshare-image` path), so nothing in the Markdown disappears silently. Alt
 * text is not previewed as a caption because LinkedIn's image path has no
 * reliable alt-text field.
 */
export function Preview({
  markdown,
  imageUrl,
}: {
  markdown: string;
  imageUrl?: string | null;
}) {
  const rendered = renderMarkdown(markdown);
  const over = rendered.char_count > LINKEDIN_MAX_CHARS;
  const image = rendered.images[0] ?? (imageUrl ? { url: imageUrl } : undefined);
  const extraImages = rendered.images.length - 1;

  return (
    <div>
      <div className={`preview ${rendered.text ? '' : 'empty'}`}>
        {rendered.text || 'Nothing to preview yet — the exact plain text LinkedIn will receive appears here.'}
      </div>

      {image && (
        <div className="attachment">
          <div className="attachment-head">Image attachment</div>
          <img className="attachment-thumb" src={image.url} alt="" loading="lazy" />
          <code className="attachment-url">{image.url}</code>
          <div className="hint">
            Attached by LinkedIn's image share. LinkedIn does not receive alt text on this path.
          </div>
          {extraImages > 0 && (
            <div className="error-text">
              {rendered.images.length} image references found — LinkedIn takes one image per post, so
              this post will be rejected. Remove all but one.
            </div>
          )}
        </div>
      )}

      {rendered.dropped_link_url && (
        <div className="hint" style={{ marginTop: 8 }}>
          Link card dropped: <code>{rendered.dropped_link_url}</code>. A post shows either a link
          card or an image, and the image wins.
        </div>
      )}

      <div className={`char-count ${over ? 'over' : ''}`}>
        {rendered.char_count} / {LINKEDIN_MAX_CHARS} characters
        {over ? ' — over the LinkedIn limit' : ''}
        {rendered.has_link_card ? ' · link card: ' + rendered.link_url : ''}
      </div>
    </div>
  );
}
