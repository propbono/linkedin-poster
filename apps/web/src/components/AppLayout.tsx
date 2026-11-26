import { Link, Outlet } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { signOut } from '../api';
import { ReconnectBanner } from './ReconnectBanner';

export function AppLayout() {
  const queryClient = useQueryClient();

  function onSignOut() {
    signOut();
    queryClient.clear();
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">LinkedIn Poster</span>
        <nav>
          <Link to="/" activeOptions={{ exact: true }}>Dashboard</Link>
          <Link to="/compose">Compose</Link>
          <Link to="/settings">Settings</Link>
          <Link to="/docs">Docs</Link>
        </nav>
        <button type="button" className="signout" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      <ReconnectBanner />
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
