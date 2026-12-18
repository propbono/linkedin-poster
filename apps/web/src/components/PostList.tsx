import type { Post } from '@linkedin-poster/render';
import { linkedinUrl, formatDate } from '../api';
import { PostPreviewCard } from './PostPreviewCard';

interface Props {
  posts: Post[];
  /** Connected account's display name, for the card's author row. */
  authorName?: string | null;
  onEdit?: (post: Post) => void;
  onRemove?: (post: Post) => void;
  showError?: boolean;
}

export function PostList({ posts, authorName, onEdit, onRemove, showError }: Props) {
  if (posts.length === 0) {
    return <div className="empty-state">Nothing here yet.</div>;
  }

  return (
    <div>
      {posts.map((post) => (
        <div className="row" key={post.id}>
          <div className="post-main">
            <div className="post-row-meta">
              <span className={`status-pill ${post.status}`}>{post.status}</span>{' '}
              <span className="post-meta">{formatDate(post.scheduled_at)}</span>
            </div>
            <PostPreviewCard
              authorName={authorName}
              text={post.rendered_text}
              imageUrl={post.image_url}
              hasLinkCard={post.has_link_card}
              linkUrl={post.link_url}
              status={post.status}
              scheduledAt={post.scheduled_at}
              postedAt={post.posted_at}
              firstComment={post.first_comment_text}
            />
            {post.status === 'POSTED' && linkedinUrl(post.linkedin_post_urn) && (
              <div className="post-meta">
                <a href={linkedinUrl(post.linkedin_post_urn)!} target="_blank" rel="noreferrer">
                  View on LinkedIn ↗
                </a>
              </div>
            )}
            {showError && post.error_log && (
              <div className="post-meta error-text">{post.error_log}</div>
            )}
            {post.first_comment_text && (
              <div className="post-meta">
                first comment:{' '}
                {post.first_comment_status === 'POSTED'
                  ? 'posted'
                  : post.first_comment_status === 'FAILED'
                    ? 'failed'
                    : 'waiting for this post to publish'}
                {post.first_comment_status === 'POSTED' && post.first_comment_posted_at
                  ? ` ${formatDate(post.first_comment_posted_at)}`
                  : ''}
              </div>
            )}
            {/* A comment failure is its own error: the post itself still published. */}
            {post.first_comment_error && (
              <div className="post-meta error-text">first comment: {post.first_comment_error}</div>
            )}
          </div>
          {(onEdit || onRemove) && post.status !== 'POSTED' && (
            <div className="actions">
              {onEdit && (
                <button onClick={() => onEdit(post)}>Edit</button>
              )}
              {onRemove && (
                <button className="danger" onClick={() => onRemove(post)}>
                  Remove
                </button>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
