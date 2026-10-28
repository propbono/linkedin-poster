/** Worker environment bindings (wrangler.toml vars + secrets). */
export interface Env {
  DB: D1Database;
  /** LinkedIn OAuth app client id (secret). */
  LINKEDIN_CLIENT_ID: string;
  /** LinkedIn OAuth app client secret (secret). */
  LINKEDIN_CLIENT_SECRET: string;
  /** Absolute redirect URI registered with LinkedIn (must match exactly). */
  LINKEDIN_REDIRECT_URI: string;
  /** Key used to encrypt the LinkedIn access token at rest in D1 (secret). */
  TOKEN_ENCRYPTION_KEY: string;
  /** DeepSeek API key for the cloud AI provider (secret). */
  DEEPSEEK_API_KEY: string;
  /** Optional bearer token guarding mutating endpoints. Empty = open. */
  AGENT_TOKEN?: string;
  /** Frontend origin, used to redirect after the OAuth callback. */
  APP_URL: string;
  /** Max posts published per UTC day (safety cap). */
  DEFAULT_DAILY_CAP: string;
  /** 'dev' | 'production'. */
  ENVIRONMENT?: string;
}
