/**
 * little Text escaping helpers.
 *
 * The ugcPosts path (what v1 posts through) takes a plain `shareCommentary.text`
 * string and needs NO escaping. The modern `rest/posts` `commentary` field,
 * however, is "little text" and reserves these characters:
 *
 *   | { } @ [ ] ( ) < > # \ * _ ~
 *
 * These must be backslash-escaped to render literally — except real `#hashtags`
 * and `@mentions`, which are structural in little text.
 *
 * These helpers exist for the rest/posts migration path and are deliberately NOT
 * applied to the v1 ugcPosts payload, so the rendered text always equals exactly
 * what is posted.
 */

const RESERVED = new Set(['|', '{', '}', '@', '[', ']', '(', ')', '<', '>', '#', '\\', '*', '_', '~']);

/** Escape every little-text reserved character (used as a primitive). */
export function escapeReserved(text: string): string {
  let out = '';
  for (const ch of text) {
    if (RESERVED.has(ch)) out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

/** Escape reserved characters but leave `#tag` and `@name` tokens untouched. */
export function escapeLittleText(text: string): string {
  return text.replace(
    /(^|[\s([{<])([#@])([A-Za-z0-9_\u00C0-\u024F-]+)/g,
    (_m, prefix: string, marker: string, token: string) => `${prefix}${marker}${token}`,
  );
}

/**
 * Full little-text escape: protect hashtags/mentions, then escape the rest.
 * Returns text safe for a `rest/posts` commentary payload.
 */
export function toLittleText(text: string): string {
  // Protect hashtags/mentions with placeholders, escape everything else, restore.
  const protectedTokens: string[] = [];
  const staged = text.replace(
    /([#@])([A-Za-z0-9_\u00C0-\u024F-]+)/g,
    (_m, marker: string, token: string) => {
      protectedTokens.push(`${marker}${token}`);
      return `\u0001${protectedTokens.length - 1}\u0001`;
    },
  );
  const escaped = escapeReserved(staged);
  return escaped.replace(
    /\u0001(\d+)\u0001/g,
    (_m, i: string) => protectedTokens[Number(i)] ?? '',
  );
}
