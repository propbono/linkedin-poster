/**
 * Browser session storage for the single-operator auth token.
 *
 * The token comes from `POST /api/auth/login` (operator password) and is sent as
 * `Authorization: Bearer <token>` on every API call. It is *not* a secret like
 * `APP_PASSWORD`/`AUTH_SECRET` — those never reach the browser. Tokens expire on
 * the worker side (default 30 days); any 401 clears it here.
 */

import { useSyncExternalStore } from 'react';

export const SESSION_TOKEN_KEY = 'linkedin-poster.session-token';

type Listener = () => void;

const listeners = new Set<Listener>();

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // e.g. storage disabled by the browser
    return null;
  }
}

export function getSessionToken(): string | null {
  return storage()?.getItem(SESSION_TOKEN_KEY) ?? null;
}

export function setSessionToken(token: string): void {
  storage()?.setItem(SESSION_TOKEN_KEY, token);
  notify();
}

export function clearSessionToken(): void {
  storage()?.removeItem(SESSION_TOKEN_KEY);
  notify();
}

export function subscribeToSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** React hook: the current token, re-rendering on login/logout. */
export function useSessionToken(): string | null {
  return useSyncExternalStore(subscribeToSession, getSessionToken, () => null);
}
