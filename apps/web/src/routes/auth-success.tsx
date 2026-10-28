import { Link } from '@tanstack/react-router';

export function AuthSuccess() {
  return (
    <div className="card">
      <h2>LinkedIn connected ✅</h2>
      <p>Your LinkedIn account is connected and auto-posting is ready.</p>
      <Link to="/" className="hint">
        Back to dashboard
      </Link>
    </div>
  );
}
