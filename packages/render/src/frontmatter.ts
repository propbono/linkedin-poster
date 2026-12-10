import type { MarkdownFileResult, MarkdownPostDraft } from './types';

/**
 * Parse flat `key: value` lines (no YAML dependency). Values are returned as
 * strings, with optional surrounding quotes stripped.
 */
export function parseKeyValueLines(lines: string[]): Record<string, string> {
  const data: Record<string, string> = {};
  for (const line of lines) {
    const match = /^\s*([A-Za-z0-9_-]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    const raw = match[2]!;
    const value =
      raw.length >= 2 &&
      ((raw.startsWith('"') && raw.endsWith('"')) ||
        (raw.startsWith("'") && raw.endsWith("'")))
        ? raw.slice(1, -1)
        : raw;
    data[key] = value;
  }
  return data;
}

/**
 * Parse a minimal YAML-style frontmatter block:
 *
 *   ---
 *   scheduled_at: 2026-11-01T09:00:00Z
 *   title: Hello
 *   ---
 *
 * `lines` must include the opening fence as its first element.
 */
export function parseFrontmatter(
  lines: string[],
): { data: Record<string, string>; bodyLines: string[] } {
  if (lines[0]?.trim() !== '---') {
    return { data: {}, bodyLines: lines };
  }
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trim() === '---') {
      close = i;
      break;
    }
  }
  if (close === -1) {
    return { data: {}, bodyLines: lines };
  }
  const data = parseKeyValueLines(lines.slice(1, close));
  return { data, bodyLines: lines.slice(close + 1) };
}

/** Normalize the scheduled_at from frontmatter (accepts a few common keys/forms). */
export function extractScheduledAt(frontmatter: Record<string, string>): string | undefined {
  const raw =
    frontmatter['scheduled_at'] ??
    frontmatter['scheduledAt'] ??
    frontmatter['schedule_at'] ??
    frontmatter['schedule'] ??
    frontmatter['when'];
  if (!raw) return undefined;
  // Accept "2026-11-01 09:00" or "2026-11-01T09:00" by swapping the space for a T.
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  // If it looks like a date-only, assume midnight UTC.
  return /^\d{4}-\d{2}-\d{2}$/.test(normalized)
    ? `${normalized}T00:00:00Z`
    : normalized;
}

/**
 * Normalize the optional first comment from frontmatter (`first_comment` or
 * `firstComment`). `\n` escapes are expanded so a single-line frontmatter
 * value can carry a multi-line comment. Returns `undefined` when the key is
 * absent or blank (no comment).
 */
export function extractFirstComment(frontmatter: Record<string, string>): string | undefined {
  const raw = frontmatter['first_comment'] ?? frontmatter['firstComment'];
  if (raw === undefined) return undefined;
  const text = raw.replace(/\\n/g, '\n').trim();
  return text === '' ? undefined : text;
}

/**
 * Normalize the image URL from frontmatter (accepts a few common keys).
 *
 * Body syntax `![alt](url)` stays the primary way to attach an image; this is
 * the per-post frontmatter equivalent used by Markdown file uploads.
 */
export function extractImage(frontmatter: Record<string, string>): string | undefined {
  const raw =
    frontmatter['image'] ?? frontmatter['image_url'] ?? frontmatter['imageUrl'] ?? frontmatter['picture'];
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Split one Markdown file into one or more posts.
 *
 * Posts are separated by a horizontal rule (`---` on its own line). Each
 * section may open with a YAML frontmatter block (`--- … ---`) carrying
 * per-post metadata such as `scheduled_at` and an optional `image`.
 */
export function splitMarkdownFile(content: string): MarkdownFileResult {
  const warnings: string[] = [];
  const normalized = content.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const posts: MarkdownPostDraft[] = [];

  let i = 0;
  const n = lines.length;

  while (i < n) {
    // Skip blank lines between sections.
    while (i < n && lines[i]!.trim() === '') i++;
    if (i >= n) break;

    // Optional frontmatter block at the start of a section.
    let frontmatter: Record<string, string> = {};
    if (lines[i]!.trim() === '---') {
      let close = -1;
      for (let j = i + 1; j < n; j++) {
        if (lines[j]!.trim() === '---') {
          close = j;
          break;
        }
      }
      if (close !== -1) {
        frontmatter = parseKeyValueLines(lines.slice(i + 1, close));
        i = close + 1;
      } else {
        // Opening fence with no closing fence: treat the fence as a separator.
        i++;
      }
    }

    // Collect the body until the next `---` separator (or EOF).
    const body: string[] = [];
    while (i < n && lines[i]!.trim() !== '---') {
      body.push(lines[i]!);
      i++;
    }
    if (i < n && lines[i]!.trim() === '---') i++; // consume the separator

    const markdown = body.join('\n').trim();
    if (markdown === '' && Object.keys(frontmatter).length === 0) continue;

    posts.push({
      markdown,
      frontmatter,
      scheduled_at: extractScheduledAt(frontmatter),
      first_comment: extractFirstComment(frontmatter),
      image: extractImage(frontmatter),
    });
  }

  if (posts.length === 0) {
    warnings.push('No posts found in file.');
  }

  return { posts, warnings };
}
