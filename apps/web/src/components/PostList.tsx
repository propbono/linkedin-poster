import type { Post } from '@linkedin-poster/render';
import { linkedinUrl, formatDate } from '../api';

interface Props {
  posts: Post[];
  onEdit?: (post: Post) => void;
  onRemove?: (post: Post) => void;
  showError?: boolean;
}

export function PostList({ posts, onEdit, onRemove, showError }: Props) {
  if (posts.length === 0) {
    return <div className="empty-state">Nothing here yet.</div>;
  }

  return (
    <div>
      {posts.map((post) => (
        <div className="row" key={post.id}>
          <div className="post-text">
            <div>
              <span className={`status-pill ${post.status}`}>{post.status}</span>{' '}
              <span className="post-meta">{formatDate(post.scheduled_at)}</span>
            </div>
            <div style={{ marginTop: 6 }}>{post.rendered_text}</div>
            {post.status === 'POSTED' && linkedinUrl(post.linkedin_post_urn) && (
              <div className="post-meta">
                <a href={linkedinUrl(post.linkedin_post_urn)!} target="_blank" rel="noreferrer">
                  View on LinkedIn ↗
                </a>
                {' · '}posted {formatDate(post.posted_at)}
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
