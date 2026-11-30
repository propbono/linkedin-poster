import { useSearch } from '@tanstack/react-router';
import { Link } from '@tanstack/react-router';
import { oauthStartUrl } from '../api';

export function AuthError() {
  const search = useSearch({ strict: false }) as { message?: string };
  return (
    <div className="card">
      <h2>LinkedIn connection failed</h2>
      <p className="error-text">{search.message ?? 'Something went wrong during authentication.'}</p>
      <p>
        <a href={oauthStartUrl()} className="hint">
          Try connecting again
        </a>
      </p>
      <Link to="/" className="hint">
        Back to dashboard
      </Link>
    </div>
  );
}
