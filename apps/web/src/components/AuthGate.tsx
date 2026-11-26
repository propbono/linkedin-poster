import { useSessionToken } from '../auth';
import { AppLayout } from './AppLayout';
import { Login } from './Login';

/**
 * Root switch: no session token -> login screen, otherwise the app. Any 401 from
 * the API clears the token (`request()`), which flips this back to the login
 * screen without a reload.
 */
export function AuthGate() {
  const token = useSessionToken();
  if (!token) return <Login />;
  return <AppLayout />;
}
