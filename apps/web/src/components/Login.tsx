import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, login } from '../api';
import { setSessionToken } from '../auth';

/**
 * Single-operator login screen. Exchanges the worker's `APP_PASSWORD` for a
 * session token and stores it in localStorage; the password itself is never
 * stored. There are no user accounts — this app has exactly one operator.
 */
export function Login() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await login(password);
      setSessionToken(result.token);
      queryClient.clear();
      setPassword('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed');
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form className="card login-card" onSubmit={onSubmit}>
        <h1>Sign in</h1>
        <p className="hint">
          This deployment is private. Enter the operator password to manage scheduled posts.
        </p>
        <label htmlFor="password">Operator password</label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={busy}
        />
        {error ? <p className="error-text">{error}</p> : null}
        <button type="submit" disabled={busy || password.length === 0}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
