import {
  POST_COLUMN_MIGRATIONS,
  POST_MEDIA_COLUMN_STATEMENTS,
  SCHEMA_STATEMENTS,
} from './schema';
import { PostsStore, type CreatePostData } from './posts';
import { SettingsStore } from './settings';
import type {
  Post,
  PostStatus,
  Stats,
  UserSettings,
} from '@linkedin-poster/render';

export {
  LOGIN_ATTEMPT_SCHEMA_STATEMENTS,
  POST_COLUMN_MIGRATIONS,
  POST_MEDIA_COLUMN_STATEMENTS,
  SCHEMA_STATEMENTS,
} from './schema';
export { PostsStore, type CreatePostData } from './posts';
export { SettingsStore } from './settings';

/**
 * Databases whose media columns are already known to exist. D1 has no
 * `ADD COLUMN IF NOT EXISTS`, so the tolerant `ALTER`s below only need to run
 * once per isolate instead of on every request (one `Repo` per request).
 */
const mediaColumnsReady = new WeakSet<D1Database>();

/**
 * Small typed repository over the D1 database. Composes the per-table stores
 * (`PostsStore`, `SettingsStore`) behind one facade so every `new Repo(db)`
 * call site keeps working unchanged.
 */
export class Repo {
  private posts: PostsStore;
  private settings: SettingsStore;

  constructor(private db: D1Database) {
    this.posts = new PostsStore(db);
    this.settings = new SettingsStore(db);
  }

  async init(): Promise<void> {
    for (const stmt of SCHEMA_STATEMENTS) {
      await this.db.prepare(stmt).run();
    }
    await this.applyMissingPostColumns();
    if (!mediaColumnsReady.has(this.db)) {
      for (const stmt of POST_MEDIA_COLUMN_STATEMENTS) {
        try {
          await this.db.prepare(stmt).run();
        } catch {
          // Column already exists (fresh database, or 0003 already applied).
        }
      }
      mediaColumnsReady.add(this.db);
    }
  }

  private async applyMissingPostColumns(): Promise<void> {
    const tableInfo = await this.db
      .prepare('PRAGMA table_info(posts)')
      .all<{ name: string }>();
    const existing = new Set((tableInfo.results ?? []).map((row) => row.name));
    for (const stmt of POST_COLUMN_MIGRATIONS) {
      const column = /ADD COLUMN\s+(\w+)/i.exec(stmt)?.[1];
      if (column && existing.has(column)) continue;
      await this.db.prepare(stmt).run();
    }
  }

  // ----- posts -----

  createPost(data: CreatePostData): Promise<Post> {
    return this.posts.createPost(data);
  }

  getPost(id: string): Promise<Post | null> {
    return this.posts.getPost(id);
  }

  listPosts(status?: PostStatus): Promise<Post[]> {
    return this.posts.listPosts(status);
  }

  getDuePosts(nowISO: string, staleBeforeISO: string): Promise<Post[]> {
    return this.posts.getDuePosts(nowISO, staleBeforeISO);
  }

  claimForPublish(id: string, nowISO: string, staleBeforeISO: string): Promise<boolean> {
    return this.posts.claimForPublish(id, nowISO, staleBeforeISO);
  }

  scheduleRetry(
    id: string,
    attempts: number,
    errorLog: string,
    nextAttemptAtISO: string,
  ): Promise<void> {
    return this.posts.scheduleRetry(id, attempts, errorLog, nextAttemptAtISO);
  }

  requeueAuthNeeded(): Promise<number> {
    return this.posts.requeueAuthNeeded();
  }

  updatePost(
    id: string,
    data: Partial<CreatePostData>,
  ): Promise<{ post: Post } | { error: string; status: 400 | 404 | 409 }> {
    return this.posts.updatePost(id, data);
  }

  deletePost(id: string): Promise<{ ok: boolean } | { error: string; status: 404 | 409 }> {
    return this.posts.deletePost(id);
  }

  setStatus(id: string, status: PostStatus, errorLog: string | null): Promise<void> {
    return this.posts.setStatus(id, status, errorLog);
  }

  markPosted(id: string, linkedinPostId: string, urn: string, atISO: string): Promise<void> {
    return this.posts.markPosted(id, linkedinPostId, urn, atISO);
  }

  markCommentPosted(id: string, commentId: string | null, atISO: string): Promise<void> {
    return this.posts.markCommentPosted(id, commentId, atISO);
  }

  setPostImageKey(id: string, r2Key: string): Promise<void> {
    return this.posts.setPostImageKey(id, r2Key);
  }

  markCommentFailed(id: string, error: string): Promise<void> {
    return this.posts.markCommentFailed(id, error);
  }

  setPostAsset(id: string, assetUrn: string, r2Key: string): Promise<void> {
    return this.posts.setPostAsset(id, assetUrn, r2Key);
  }

  countPostedOn(dateKey: string): Promise<number> {
    return this.posts.countPostedOn(dateKey);
  }

  stats(dailyCap: number): Promise<Stats> {
    return this.posts.stats(dailyCap);
  }

  // ----- settings -----

  getSetting<T = string>(key: string): Promise<T | null> {
    return this.settings.getSetting<T>(key);
  }

  setSetting(key: string, value: unknown): Promise<void> {
    return this.settings.setSetting(key, value);
  }

  getSettings(): Promise<UserSettings> {
    return this.settings.getSettings();
  }
}
