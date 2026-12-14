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

/**
 * Normalize a `scheduled_at` value to a millisecond-precision UTC ISO string.
 *
 * The queue query compares `scheduled_at <= now` as strings in D1, so every
 * stored value must share one UTC format (`2026-12-01T09:00:00.000Z`): an
 * offset like `-05:00` or a whole-minute `...Z` without milliseconds would
 * otherwise sort against the cutoff at the wrong instant (early or late).
 *
 * Zone-less date/time strings (`2026-12-01T09:00`, `2026-12-01 09:00`) are
 * interpreted as UTC — the worker and cron run in UTC, so treating them as the
 * machine's local zone would make the result environment-dependent. Returns
 * `null` when the value cannot be parsed (callers reject it).
 */
export function normalizeScheduledAt(value: string): string | null {
  let candidate = value.trim();
  if (candidate === '') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
    candidate = `${candidate}T00:00:00Z`;
  } else {
    if (!candidate.includes('T')) candidate = candidate.replace(' ', 'T');
    if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(candidate)) candidate = `${candidate}Z`;
  }
  const ms = Date.parse(candidate);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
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
 * per-post metadata such as `scheduled_at` and an optional `image`. A body
 * line written as `\---` is a literal `---` (never a separator).
 *
 * Because a bare `---` line inside a body would otherwise silently split one
 * post into two, `warnings` reports the ambiguous cases: a leading `---` with
 * no closing `---` (treated as a separator, leaving an empty first section),
 * a `---` block whose contents are not `key: value` metadata (body text
 * swallowed as frontmatter), and empty sections skipped between separators.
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
        const fmLines = lines.slice(i + 1, close);
        frontmatter = parseKeyValueLines(fmLines);
        const swallowed = fmLines.filter(
          (l) => l.trim() !== '' && !/^\s*[A-Za-z0-9_-]+\s*:/.test(l),
        );
        if (swallowed.length > 0) {
          warnings.push(
            'A "---" block contained lines that are not `key: value` frontmatter and were dropped. ' +
              'If that `---` was meant as a post separator, escape it as "\\---" to keep it in the body.',
          );
        }
        i = close + 1;
      } else {
        // Opening fence with no closing fence: treat the fence as a separator.
        warnings.push(
          'The file starts with "---" and has no closing "---": it was treated as a post separator, ' +
            'leaving an empty first section. Escape it as "\\---" for a literal "---".',
        );
        i++;
      }
    }

    // Collect the body until the next `---` separator (or EOF). `\---` is an
    // escaped literal `---` inside the body, never a separator.
    const body: string[] = [];
    while (i < n && lines[i]!.trim() !== '---') {
      body.push(lines[i]!.trim() === '\\---' ? '---' : lines[i]!);
      i++;
    }
    if (i < n && lines[i]!.trim() === '---') i++; // consume the separator

    const markdown = body.join('\n').trim();
    if (markdown === '' && Object.keys(frontmatter).length === 0) {
      warnings.push('An empty post section between "---" separators was ignored.');
      continue;
    }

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
