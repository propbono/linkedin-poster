/** Worker environment bindings (wrangler.toml vars + secrets). */
export interface Env {
  DB: D1Database;
  /**
   * R2 bucket holding the source binary of image posts (never D1). Bound as
   * `[[r2_buckets]] binding = "MEDIA"`; optional so a text-only deployment
   * still boots, and image posts then fail with an actionable error.
   */
  MEDIA?: R2Bucket;
  /** LinkedIn OAuth app client id (secret). */
  LINKEDIN_CLIENT_ID: string;
  /** LinkedIn OAuth app client secret (secret). */
  LINKEDIN_CLIENT_SECRET: string;
  /** Absolute redirect URI registered with LinkedIn (must match exactly). */
  LINKEDIN_REDIRECT_URI: string;
  /**
   * Key used to encrypt the LinkedIn access token at rest in D1 (secret).
   * Must be at least 32 characters; connecting fails closed otherwise.
   */
  TOKEN_ENCRYPTION_KEY: string;
  /** DeepSeek API key for the cloud AI provider (secret). */
  DEEPSEEK_API_KEY: string;
  /**
   * Bearer token for the CLI / agent namespace (`/api/agent/*`). When unset the
   * agent routes are rejected (except under the local-only dev bypass — see
   * `gate.ts`).
   */
  AGENT_TOKEN?: string;
  /**
   * Single operator password for the browser login (`POST /api/auth/login`).
   * Optional binding so local dev can run without secrets; the app fails closed
   * when it is missing (see `gate.ts`).
   */
  APP_PASSWORD?: string;
  /** HMAC key used to sign/verify stateless session tokens (Worker secret). */
  AUTH_SECRET?: string;
  /** Session lifetime in seconds (default 30 days). Non-secret config. */
  SESSION_TTL_SECONDS?: string;
  /**
   * Frontend origin: used for the OAuth callback redirect, CORS, and as the
   * non-client-forgeable signal for the local-only dev bypass (see `gate.ts`).
   */
  APP_URL: string;
  /** Max posts published per UTC day (safety cap). */
  DEFAULT_DAILY_CAP: string;
  /** 'dev' | 'production'. */
  ENVIRONMENT?: string;
  /**
   * Explicit opt-in for `POST /api/debug/run-scheduler` (must be exactly
   * `"true"`). `ENVIRONMENT=dev` alone is never enough to expose it.
   */
  ENABLE_DEBUG_SCHEDULER?: string;
}
