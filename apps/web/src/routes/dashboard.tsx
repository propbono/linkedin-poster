import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Post } from '@linkedin-poster/render';
import { useStats, usePosts, useAuthStatus, deletePost } from '../api';
import { PostList } from '../components/PostList';

export function Dashboard() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const stats = useStats();
  const posts = usePosts();
  const auth = useAuthStatus();
  const authorName = auth.data?.name ?? null;

  const removeMutation = useMutation({
    mutationFn: deletePost,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  });

  const all = posts.data ?? [];
  // POSTING is the scheduler's short-lived in-flight claim; show it with pending
  // so a post never vanishes from the list while it is being published.
  const pending = all.filter((p) => p.status === 'PENDING' || p.status === 'POSTING');
  const problem = all.filter((p) => p.status === 'FAILED' || p.status === 'AUTH_NEEDED');
  const posted = all.filter((p) => p.status === 'POSTED');

  const s = stats.data;

  return (
    <div>
      <h1>Dashboard</h1>

      <div className="stats">
        <div className="stat">
          <div className="num">{s?.pending ?? '—'}</div>
          <div className="label">Pending</div>
        </div>
        <div className="stat ok">
          <div className="num">{s?.posted ?? '—'}</div>
          <div className="label">Posted</div>
        </div>
        <div className="stat danger">
          <div className="num">{s?.failed ?? '—'}</div>
          <div className="label">Failed</div>
        </div>
        <div className="stat danger">
          <div className="num">{s?.auth_needed ?? '—'}</div>
          <div className="label">Auth needed</div>
        </div>
        <div className="stat">
          <div className="num">
            {s ? `${s.posted_today}/${s.daily_cap}` : '—'}
          </div>
          <div className="label">Posted today (cap)</div>
        </div>
      </div>

      <div className="card">
        <h2>Pending &amp; needs attention</h2>
        <PostList
          posts={[...pending, ...problem]}
          authorName={authorName}
          onEdit={(p: Post) => navigate({ to: '/compose/$postId', params: { postId: p.id } })}
          onRemove={(p: Post) => {
            if (confirm(`Remove this post?\n\n${p.rendered_text.slice(0, 120)}`)) {
              removeMutation.mutate(p.id);
            }
          }}
          showError
        />
      </div>

      <div className="card">
        <h2>Posted history</h2>
        <PostList posts={posted} authorName={authorName} />
      </div>
    </div>
  );
}
