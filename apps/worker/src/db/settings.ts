import { DEFAULT_SETTINGS, type UserSettings } from '@linkedin-poster/render';

export class SettingsStore {
  constructor(private db: D1Database) {}

  // ----- settings -----

  async getSetting<T = string>(key: string): Promise<T | null> {
    const row = await this.db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first<{ value: string }>();
    if (!row) return null;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return row.value as unknown as T;
    }
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    const now = new Date().toISOString();
    const json = typeof value === 'string' ? value : JSON.stringify(value);
    await this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(key, json, now)
      .run();
  }

  async getSettings(): Promise<UserSettings> {
    const stored = await this.getSetting<UserSettings>('prefs');
    return stored ? { ...DEFAULT_SETTINGS, ...stored } : { ...DEFAULT_SETTINGS };
  }
}
