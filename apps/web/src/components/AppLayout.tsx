import { Link, Outlet } from '@tanstack/react-router';
import { ReconnectBanner } from './ReconnectBanner';

export function AppLayout() {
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
      </header>
      <ReconnectBanner />
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
