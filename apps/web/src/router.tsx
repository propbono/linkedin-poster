import { createRouter, createRoute, createRootRoute } from '@tanstack/react-router';
import { AppLayout } from './components/AppLayout';
import { Dashboard } from './routes/dashboard';
import { Compose } from './routes/compose';
import { Settings } from './routes/settings';
import { AuthSuccess } from './routes/auth-success';
import { AuthError } from './routes/auth-error';
import { Docs } from './routes/docs';

const rootRoute = createRootRoute({ component: AppLayout });

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: Dashboard,
});

const composeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/compose',
  component: Compose,
});

const composeEditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/compose/$postId',
  component: Compose,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: Settings,
});

const authSuccessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/success',
  component: AuthSuccess,
});

const authErrorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/error',
  component: AuthError,
});

const docsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/docs',
  component: Docs,
});

const routeTree = rootRoute.addChildren([
  dashboardRoute,
  composeRoute,
  composeEditRoute,
  settingsRoute,
  authSuccessRoute,
  authErrorRoute,
  docsRoute,
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
