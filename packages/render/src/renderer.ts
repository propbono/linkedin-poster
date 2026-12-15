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
 *   - `**bold**`/`_i_`   → literal text, markers stripped (only when they form
 *     a valid emphasis pair; a lone `*`/`_` such as `2 * 3` is kept verbatim)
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

type DelimiterRun = {
  char: '*' | '_';
  count: number;
  canOpen: boolean;
  canClose: boolean;
};

function isWhitespace(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch);
}

function isPunctuation(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{P}\p{S}]/u.test(ch);
}

/**
 * Strip `*`/`_` emphasis markers using CommonMark's delimiter-run rules: an
 * opening run may not be followed by whitespace, a closing run may not be
 * preceded by whitespace, and intraword `_` runs do not open/close. Runs of
 * different lengths are distinct delimiters, so a `*` inside `**` (or `***`)
 * never pairs as a single `*`. Plain text such as a cron schedule, `2 * 3`,
 * `ls *.md`, or `SELECT * FROM t` is left untouched.
 */
function stripEmphasis(src: string): string {
  const parts: Array<string | DelimiterRun> = [];
  let i = 0;
  let textStart = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch !== '*' && ch !== '_') {
      i++;
      continue;
    }
    if (i > textStart) parts.push(src.slice(textStart, i));
    let end = i + 1;
    while (end < src.length && src[end] === ch) end++;
    const before = i > 0 ? src[i - 1] : undefined;
    const after = end < src.length ? src[end] : undefined;
    const beforeWs = isWhitespace(before);
    const afterWs = isWhitespace(after);
    const beforePunct = isPunctuation(before);
    const afterPunct = isPunctuation(after);
    const leftFlanking = !afterWs && (!afterPunct || beforeWs || beforePunct);
    const rightFlanking = !beforeWs && (!beforePunct || afterWs || afterPunct);
    const canOpen = ch === '*'
      ? leftFlanking
      : leftFlanking && (!rightFlanking || beforePunct);
    const canClose = ch === '*'
      ? rightFlanking
      : rightFlanking && (!leftFlanking || afterPunct);
    parts.push({ char: ch, count: end - i, canOpen, canClose });
    i = end;
    textStart = i;
  }
  if (textStart < src.length) parts.push(src.slice(textStart));

  // Pair each closing run with the nearest preceding opening run of the same
  // character and length; matched runs lose all their marker characters.
  const runs = parts.filter((p): p is DelimiterRun => typeof p !== 'string');
  for (let ci = 0; ci < runs.length; ci++) {
    const closer = runs[ci]!;
    if (!closer.canClose || closer.count === 0) continue;
    for (let oi = ci - 1; oi >= 0; oi--) {
      const opener = runs[oi]!;
      if (
        opener.count === 0 ||
        !opener.canOpen ||
        opener.char !== closer.char ||
        opener.count !== closer.count
      ) {
        continue;
      }
      opener.count = 0;
      closer.count = 0;
      break;
    }
  }

  let out = '';
  for (const part of parts) {
    if (typeof part === 'string') out += part;
    else if (part.count > 0) out += part.char.repeat(part.count);
  }
  return out;
}

/**
 * Parse a Markdown inline-link destination starting at the `(` at `openParen`.
 *
 * Parentheses are balanced inside the destination (so
 * `https://example.com/a_(1).png` is kept whole), an optional quoted title is
 * skipped, and the returned `end` points just past the closing `)`. Returns
 * `null` when the construct is unterminated or has an empty destination.
 */
function parseInlineDestination(
  src: string,
  openParen: number,
): { url: string; end: number } | null {
  if (src[openParen] !== '(') return null;
  let i = openParen + 1;
  while (i < src.length && /\s/.test(src[i]!)) i++;
  const start = i;
  let depth = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (/\s/.test(ch)) break;
    if (ch === '(') {
      depth++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (depth === 0) break;
      depth--;
      i++;
      continue;
    }
    i++;
  }
  const url = src.slice(start, i);
  if (url === '') return null;
  // Optional whitespace and an optional quoted title before the closing `)`.
  while (i < src.length && /\s/.test(src[i]!)) i++;
  const quote = src[i];
  if (quote === '"' || quote === "'") {
    i++;
    while (i < src.length && src[i] !== quote) {
      if (src[i] === '\\' && i + 1 < src.length) i += 2;
      else i++;
    }
    if (i >= src.length) return null;
    i++;
    while (i < src.length && /\s/.test(src[i]!)) i++;
  }
  if (src[i] !== ')') return null;
  return { url, end: i + 1 };
}

/**
 * Replace inline images `![alt](url)` and links `[text](url)` in one pass,
 * using the URL-aware destination parser above. Images become attachments (no
 * text), links become their URL as plain text; both are stashed so later
 * emphasis/bare-URL passes cannot touch them.
 */
function replaceLinkSyntax(
  src: string,
  urls: string[],
  images: ImageAttachment[],
  stash: (value: string) => string,
): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length) {
      out += src.slice(i, i + 2);
      i += 2;
      continue;
    }
    const isImage = ch === '!' && src[i + 1] === '[';
    if (ch !== '[' && !isImage) {
      out += ch;
      i++;
      continue;
    }
    const openBracket = isImage ? i + 1 : i;
    const closeBracket = src.indexOf(']', openBracket + 1);
    if (closeBracket === -1) {
      out += ch;
      i++;
      continue;
    }
    const dest = parseInlineDestination(src, closeBracket + 1);
    if (!dest) {
      out += ch;
      i++;
      continue;
    }
    if (isImage) {
      images.push({ url: cleanUrl(dest.url) });
      out += stash('');
    } else {
      const clean = cleanUrl(dest.url);
      urls.push(clean);
      out += stash(clean);
    }
    i = dest.end;
  }
  return out;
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

  // 2–3. Images `![alt](url)` → an attachment (no text, no alt text — the
  //    LinkedIn image path does not carry it); links `[text](url)` → the URL
  //    as plain text. Destinations are parsed with balanced parentheses so a
  //    URL like `…/a_(1).png` is not truncated at the first `)`.
  s = replaceLinkSyntax(s, urls, images, stash);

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
  s = stripEmphasis(s).replace(/~~([^~]+)~~/g, '$1');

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
  let fenceLen = 0;

  for (const raw of lines) {
    const line = raw;
    const trimmed = line.trim();

    if (inFence) {
      const close = /^(`{3,}|~{3,})$/.exec(trimmed);
      if (close && trimmed[0] === fenceTick && close[1]!.length >= fenceLen) {
        inFence = false;
        fenceTick = '';
        fenceLen = 0;
      } else {
        out.push(line);
      }
      continue;
    }

    const open = /^(`{3,}|~{3,})/.exec(trimmed);
    if (open) {
      inFence = true;
      fenceTick = trimmed[0]!;
      fenceLen = open[1]!.length;
      continue;
    }

    if (trimmed === '') {
      out.push('');
      continue;
    }

    if (trimmed === '\\---') {
      out.push('---');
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

  // UTF-16 code units (`String#length`): an upper bound on both code points
  // and grapheme clusters, so it never undercounts against whatever rule
  // LinkedIn actually uses. `LINKEDIN_MAX_CHARS` leaves a safety margin.
  const char_count = text.length;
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
