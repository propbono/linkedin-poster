import type { ImageAttachment, RenderResult } from './types';

/**
 * Markdown → LinkedIn plain-text renderer.
 *
 * LinkedIn post bodies (ugcPosts `shareCommentary.text`) are plain text only:
 * no bold, italics, headings, or code styling — just newlines, `#hashtags`,
 * `@mentions`, and an optional link card. This renderer is a *lossy* conversion
 * to the exact string that gets posted, so the UI preview and the API payload
 * are guaranteed to match.
 *
 * Images are the one exception to "text only": `![alt](url)` becomes a
 * structured attachment (`images`) *beside* the text instead of literal text.
 * LinkedIn attaches the binary on the `feedshare-image` path, which has no
 * reliable alt-text field, so the alt text is not used and no alt metadata is
 * claimed anywhere. A post cannot carry both a link card and an image on
 * `shareContent`, so an image suppresses the link card and the dropped URL is
 * reported in `dropped_link_url` (never silently).
 *
 * Rules (locked in the requirements research §4.4):
 *   - `# Heading`        → heading text on its own line
 *   - `**bold**`/`_i_`   → literal text, markers stripped
 *   - `- item` / `* item`→ `• item`
 *   - `1. item`          → `1. item`
 *   - `[text](url)`      → the URL as plain text
 *   - `![alt](url)`      → an image attachment in `images` (no text emitted)
 *   - `#tag` / `@Name`   → verbatim (hashtags / mentions)
 *   - `> quote`          → quote text, markers stripped
 *   - `` `code` `` / fences → literal code text
 *   - `---` (in a file)  → post separator (see frontmatter.ts)
 */

const PLACEHOLDER_RE = /\u0001(\d+)\u0001/g;

/** Strip common trailing punctuation that is not part of a URL. */
function cleanUrl(url: string): string {
  return url.replace(/[.,;:!?]+$/, '');
}

/**
 * Transform inline Markdown in a single text fragment, collecting every URL and
 * image reference encountered. Returns the rendered plain text.
 */
function processInline(text: string, urls: string[], images: ImageAttachment[]): string {
  const ph: string[] = [];
  const stash = (value: string): string => {
    ph.push(value);
    return `\u0001${ph.length - 1}\u0001`;
  };

  let s = text;

  // 1. Inline code spans first — contents are literal.
  s = s.replace(/`([^`]+)`/g, (_m, code: string) => stash(code));

  // 2. Images `![alt](url)` → an attachment; the reference emits no text.
  //    (No alt text: the LinkedIn image upload path does not carry it.)
  s = s.replace(
    /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g,
    (_m, _alt: string, url: string) => {
      images.push({ url: cleanUrl(url) });
      return stash('');
    },
  );

  // 3. Links `[text](url)` → the URL as plain text.
  s = s.replace(
    /\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g,
    (_m, _text: string, url: string) => {
      const clean = cleanUrl(url);
      urls.push(clean);
      return stash(clean);
    },
  );

  // 4. Autolinks `<https://…>` → the URL.
  s = s.replace(/<((?:https?|ftp):\/\/[^>\s]+)>/g, (_m, url: string) => {
    const clean = cleanUrl(url);
    urls.push(clean);
    return stash(clean);
  });

  // 5. Bare URLs (on remaining text, after link/autolink syntax is stashed).
  s = s.replace(/(?:https?|ftp):\/\/[^\s<>()[\]"']+/g, (url: string) => {
    const clean = cleanUrl(url);
    urls.push(clean);
    return stash(clean);
  });

  // 6. Emphasis — markers stripped (no rich text on LinkedIn).
  s = s
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1$2')
    .replace(/(^|[^_])\b_([^_\s][^_]*?)_\b/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1');

  // 7. Restore stashed literal fragments.
  s = s.replace(PLACEHOLDER_RE, (_m, i: string) => ph[Number(i)] ?? '');

  return s;
}

/** True if a line is a horizontal rule (`---`, `***`, `___` with 3+ repeats). */
function isHorizontalRule(trimmed: string): boolean {
  return /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed);
}

/**
 * Render a single Markdown document to LinkedIn plain text.
 */
export function renderMarkdown(md: string): RenderResult {
  const urls: string[] = [];
  const images: ImageAttachment[] = [];
  const normalized = md.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const out: string[] = [];

  let inFence = false;
  let fenceTick = '';

  for (const raw of lines) {
    const line = raw;
    const trimmed = line.trim();

    if (inFence) {
      if (/^(`{3,}|~{3,})$/.test(trimmed) && trimmed[0] === fenceTick) {
        inFence = false;
        fenceTick = '';
      } else {
        out.push(line);
      }
      continue;
    }

    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = true;
      fenceTick = trimmed[0]!;
      continue;
    }

    if (trimmed === '') {
      out.push('');
      continue;
    }

    if (isHorizontalRule(trimmed)) {
      continue;
    }

    // Heading
    let m = /^(#{1,6})\s+(.*)$/.exec(line);
    if (m) {
      const text = processInline(m[2]!.trim(), urls, images).trim();
      if (text) out.push(text);
      continue;
    }

    // Blockquote
    m = /^\s*>\s?(.*)$/.exec(line);
    if (m) {
      const text = processInline(m[1]!.trim(), urls, images).trim();
      if (text) out.push(text);
      continue;
    }

    // Unordered list
    m = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (m) {
      const text = processInline(m[1]!.trim(), urls, images).trim();
      out.push(text ? `• ${text}` : '•');
      continue;
    }

    // Ordered list
    m = /^\s*(\d{1,9})[.)]\s+(.*)$/.exec(line);
    if (m) {
      const text = processInline(m[2]!.trim(), urls, images).trim();
      out.push(`${m[1]}. ${text}`);
      continue;
    }

    // Regular paragraph line
    out.push(processInline(line.trim(), urls, images).trim());
  }

  // Collapse runs of blank lines and trim leading/trailing whitespace.
  const collapsed: string[] = [];
  let blankRun = 0;
  for (const l of out) {
    if (l.trim() === '') {
      blankRun++;
      if (blankRun <= 1) collapsed.push('');
    } else {
      blankRun = 0;
      collapsed.push(l);
    }
  }
  const text = collapsed.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');

  const char_count = [...text].length;
  // `shareContent` holds either a link card or media, never both: an image wins.
  const single_url = urls.length === 1 ? urls[0]! : null;
  const has_media = images.length > 0;
  const has_link_card = !has_media && single_url !== null;
  const link_url = has_link_card ? single_url : null;

  return {
    text,
    char_count,
    urls,
    has_link_card,
    link_url,
    images,
    dropped_link_url: has_media ? single_url : null,
  };
}
