import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, login, oauthStartUrl, request } from '../src/api';
import { SESSION_TOKEN_KEY, clearSessionToken, getSessionToken, setSessionToken } from '../src/auth';

class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function installFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
  clearSessionToken();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('api client auth header', () => {
  it('sends Authorization: Bearer when a session token exists', async () => {
    setSessionToken('test-session-token');
    const fetchMock = installFetch(() => jsonResponse(200, { pending: 0 }));

    await request('/api/stats');

    const [, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer test-session-token');
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('omits the Authorization header when there is no token', async () => {
    const fetchMock = installFetch(() => jsonResponse(200, { posts: [] }));
    await request('/api/posts');

    const [, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Record<string, string>;
    expect(headers['Authorization']).toBeUndefined();
  });

  it('clears the stored token on 401 and throws ApiError', async () => {
    setSessionToken('expired-token');
    installFetch(() => jsonResponse(401, { error: 'unauthorized' }));

    await expect(request('/api/posts')).rejects.toMatchObject({ status: 401 });
    expect(getSessionToken()).toBeNull();
    expect(localStorage.getItem(SESSION_TOKEN_KEY)).toBeNull();
  });

  it('keeps the token on non-401 errors', async () => {
    setSessionToken('valid-token');
    installFetch(() => jsonResponse(400, { error: 'Invalid JSON body' }));

    await expect(request('/api/posts')).rejects.toBeInstanceOf(ApiError);
    expect(getSessionToken()).toBe('valid-token');
  });
});

describe('login', () => {
  it('posts the password and returns the session token', async () => {
    const fetchMock = installFetch(() =>
      jsonResponse(200, {
        token: 'issued-token',
        token_type: 'Bearer',
        expires_at: '2027-01-01T00:00:00.000Z',
        expires_in: 2_592_000,
      }),
    );

    const result = await login('operator-password');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/auth/login');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ password: 'operator-password' });
    expect(result.token).toBe('issued-token');
  });

  it('surfaces the throttle message on 429', async () => {
    installFetch(() =>
      jsonResponse(429, {
        error: 'too_many_attempts',
        message: 'Too many failed logins. Try again later.',
      }),
    );

    await expect(login('wrong')).rejects.toMatchObject({
      status: 429,
      message: 'Too many failed logins. Try again later.',
    });
  });
});

describe('oauthStartUrl', () => {
  it('prefixes the API base when VITE_API_URL is set', () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example.com');
    expect(oauthStartUrl()).toBe('https://worker.example.com/api/auth/login');
  });

  it('stays relative when VITE_API_URL is unset', () => {
    vi.stubEnv('VITE_API_URL', '');
    expect(oauthStartUrl()).toBe('/api/auth/login');
  });
});

describe('session token store', () => {
  it('persists, updates and clears the token', () => {
    expect(getSessionToken()).toBeNull();
    setSessionToken('a');
    expect(getSessionToken()).toBe('a');
    setSessionToken('b');
    expect(getSessionToken()).toBe('b');
    clearSessionToken();
    expect(getSessionToken()).toBeNull();
  });
});
