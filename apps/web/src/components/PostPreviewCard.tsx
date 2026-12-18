import type { PostStatus } from '@linkedin-poster/render';
import { formatPostTime } from '../api';

/**
 * LinkedIn-style post card: the same elements the feed shows for this app's
 * posts — author row (initials avatar, name, timeline), the exact post text,
 * the full-width image attachment or the link card, and the first comment.
 *
 * Purely presentational: data comes from props. Neither the image alt text nor
 * the card claims anything LinkedIn does not receive — the image share path has
 * no reliable alt-text field, so the alt here is a generic attachment label for
 * screen readers, not the Markdown alt (which is discarded by the renderer).
 */
export interface PostPreviewCardProps {
  /** Connected account's display name (missing falls back to "You"). */
  authorName?: string | null;
  /** The exact rendered text LinkedIn receives (`rendered_text`). */
  text: string;
  /** Placeholder shown when `text` is empty (compose preview). */
  placeholder?: string;
  /** Source image attached to the post (`image_url`). */
  imageUrl?: string | null;
  /** True when the post carries a link card (`has_link_card`). */
  hasLinkCard?: boolean;
  /** The single URL rendered as the link card (`link_url`). */
  linkUrl?: string | null;
  /** Post status; drives the timeline wording ("Posted …" vs "Scheduled …"). */
  status?: PostStatus;
  scheduledAt?: string | null;
  postedAt?: string | null;
  /** The exact first-comment text, when the post has one. */
  firstComment?: string | null;
}

/** Initials for the circular avatar (decorative, hidden from assistive tech). */
export function authorInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 1).toUpperCase();
  return `${parts[0]![0]!}${parts[parts.length - 1]![0]!}`.toUpperCase();
}

/** Timeline line under the author name: "Posted 17 Dec, 11:00" / "Scheduled …". */
export function postTimelineLabel({
  status,
  scheduledAt,
  postedAt,
}: {
  status?: PostStatus;
  scheduledAt?: string | null;
  postedAt?: string | null;
}): string {
  if (status === 'POSTED') {
    const when = formatPostTime(postedAt ?? scheduledAt);
    return when ? `Posted ${when}` : 'Posted';
  }
  const when = formatPostTime(scheduledAt);
  if (when) return `Scheduled ${when}`;
  return status === 'FAILED' || status === 'AUTH_NEEDED' ? 'Not published' : 'Scheduled';
}

/** Host name shown as the link-card title (there is no fetched page title). */
function linkCardTitle(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** A link-card href is only safe to render for http(s) destinations. */
function isHttpUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function PostPreviewCard({
  authorName,
  text,
  placeholder,
  imageUrl,
  hasLinkCard,
  linkUrl,
  status,
  scheduledAt,
  postedAt,
  firstComment,
}: PostPreviewCardProps) {
  const name = authorName?.trim() || 'You';
  const initials = authorInitials(name);
  const timeline = postTimelineLabel({ status, scheduledAt, postedAt });
  const showLinkCard = !!hasLinkCard && linkUrl != null && isHttpUrl(linkUrl);

  return (
    <article className="li-card">
      <div className="li-card-head">
        <div className="li-avatar" aria-hidden="true">
          {initials}
        </div>
        <div className="li-author">
          <div className="li-author-name">{name}</div>
          <div className="li-author-meta">{timeline}</div>
        </div>
      </div>

      {(text || placeholder) && (
        <div className={`li-post-text${text ? '' : ' empty'}`}>
          {text || placeholder}
        </div>
      )}

      {imageUrl && (
        <img className="li-post-image" src={imageUrl} alt="Image attachment" loading="lazy" />
      )}

      {showLinkCard && (
        <a
          className="li-link-card"
          href={linkUrl}
          target="_blank"
          rel="noreferrer"
          aria-label={`Link card: ${linkUrl}`}
        >
          <span className="li-link-card-title">{linkCardTitle(linkUrl)}</span>
          <span className="li-link-card-url">{linkUrl}</span>
        </a>
      )}

      {firstComment && (
        <div className="li-comment">
          <div className="li-avatar li-avatar-sm" aria-hidden="true">
            {initials}
          </div>
          <div className="li-comment-body">
            <div className="li-comment-author">{name}</div>
            <div className="li-comment-text">{firstComment}</div>
          </div>
        </div>
      )}
    </article>
  );
}
