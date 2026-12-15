import { describe, it, expect } from 'vitest';
import { renderMarkdown } from '../src/renderer';
import {
  splitMarkdownFile,
  parseFrontmatter,
  extractImage,
  normalizeScheduledAt,
} from '../src/frontmatter';
import { toLittleText } from '../src/little-text';
import { LINKEDIN_MAX_CHARS, LINKEDIN_MAX_COMMENT_CHARS, LINKEDIN_DOCUMENTED_MAX_CHARS, LINKEDIN_CHAR_SAFETY_MARGIN } from '../src/types';

describe('renderMarkdown', () => {
  it('renders headings as plain lines', () => {
    const r = renderMarkdown('# Hello World');
    expect(r.text).toBe('Hello World');
  });

  it('strips bold and italic markers', () => {
    const r = renderMarkdown('This is **bold** and _italic_ and *also italic*.');
    expect(r.text).toBe('This is bold and italic and also italic.');
  });

  it('leaves asterisks in a plain-text cron expression unchanged', () => {
    const r = renderMarkdown('crons = ["*/15 * * * *"]');
    expect(r.text).toBe('crons = ["*/15 * * * *"]');
  });

  it('leaves asterisks in prose multiplication, globs and SQL unchanged', () => {
    expect(renderMarkdown('2 * 3 * 4').text).toBe('2 * 3 * 4');
    expect(renderMarkdown('ls *.md').text).toBe('ls *.md');
    expect(renderMarkdown('SELECT * FROM posts WHERE a = 1').text).toBe(
      'SELECT * FROM posts WHERE a = 1',
    );
  });

  it('strips real asterisk and underscore emphasis', () => {
    expect(renderMarkdown('**bold**').text).toBe('bold');
    expect(renderMarkdown('__bold__').text).toBe('bold');
    expect(renderMarkdown('*italic*').text).toBe('italic');
    expect(renderMarkdown('_italic_').text).toBe('italic');
    expect(renderMarkdown('~~strike~~').text).toBe('strike');
    expect(renderMarkdown('**a** and **b**').text).toBe('a and b');
  });

  it('leaves a lone asterisk untouched', () => {
    expect(renderMarkdown('a * b').text).toBe('a * b');
    expect(renderMarkdown('*').text).toBe('*');
  });

  it('renders unordered lists as bullets', () => {
    const r = renderMarkdown('- one\n- two\n* three');
    expect(r.text).toBe('• one\n• two\n• three');
  });

  it('keeps ordered list numbering', () => {
    const r = renderMarkdown('1. first\n2. second');
    expect(r.text).toBe('1. first\n2. second');
  });

  it('turns links into plain URLs and detects a single link card', () => {
    const r = renderMarkdown('Read [my post](https://example.com/a) now');
    expect(r.text).toBe('Read https://example.com/a now');
    expect(r.has_link_card).toBe(true);
    expect(r.link_url).toBe('https://example.com/a');
  });

  it('does not emit a link card when there are multiple URLs', () => {
    const r = renderMarkdown('[a](https://a.com) and [b](https://b.com)');
    expect(r.has_link_card).toBe(false);
    expect(r.urls).toEqual(['https://a.com', 'https://b.com']);
  });

  it('passes hashtags and mentions through verbatim', () => {
    const r = renderMarkdown('Great thread by @Jane about #coding and #ai');
    expect(r.text).toBe('Great thread by @Jane about #coding and #ai');
  });

  it('keeps inline code and fenced code literal', () => {
    const r = renderMarkdown('Use `npm run dev`.\n\n```\nconst x = 1;\n```');
    expect(r.text).toBe('Use npm run dev.\n\nconst x = 1;');
  });

  it('strips blockquote markers', () => {
    const r = renderMarkdown('> a quote');
    expect(r.text).toBe('a quote');
  });

  it('extracts bare URLs', () => {
    const r = renderMarkdown('Check https://example.com/x now');
    expect(r.text).toBe('Check https://example.com/x now');
    expect(r.urls).toEqual(['https://example.com/x']);
    expect(r.has_link_card).toBe(true);
  });

  it('reports character count in UTF-16 code units (conservative)', () => {
    const r = renderMarkdown('Hi 😀');
    expect(r.text).toBe('Hi 😀');
    expect(r.char_count).toBe(5); // 'H', 'i', ' ' + 2 UTF-16 code units for the emoji
    expect(r.char_count).toBe(r.text.length);
  });

  it('enforces the post cap with a safety margin under the documented 3,000 limit', () => {
    expect(LINKEDIN_DOCUMENTED_MAX_CHARS).toBe(3000);
    expect(LINKEDIN_CHAR_SAFETY_MARGIN).toBeGreaterThan(0);
    expect(LINKEDIN_MAX_CHARS).toBe(LINKEDIN_DOCUMENTED_MAX_CHARS - LINKEDIN_CHAR_SAFETY_MARGIN);
    expect(LINKEDIN_MAX_CHARS).toBeLessThan(3000);
    // Astral emoji are two UTF-16 code units each, so 1,476 emoji (1,476 code
    // points) already exceed the enforced cap.
    const r = renderMarkdown('😀'.repeat(1476));
    expect([...r.text].length).toBe(1476);
    expect(r.char_count).toBe(2952);
    expect(r.char_count).toBeGreaterThan(LINKEDIN_MAX_CHARS);
  });

  it('only closes a fence with a run at least as long as the opener', () => {
    const r = renderMarkdown('````\n```\nconst x = 1;\n````');
    expect(r.text).toBe('```\nconst x = 1;');
  });

  it('keeps a shorter tilde fence line inside a longer fence', () => {
    const r = renderMarkdown('~~~~\n~~~\ncode\n~~~~');
    expect(r.text).toBe('~~~\ncode');
  });

  it('keeps a balanced-parentheses image URL intact', () => {
    const r = renderMarkdown('![x](https://example.com/a_(1).png)');
    expect(r.text).toBe('');
    expect(r.images).toEqual([{ url: 'https://example.com/a_(1).png' }]);
  });

  it('keeps a balanced-parentheses link URL intact', () => {
    const r = renderMarkdown('See [doc](https://en.wikipedia.org/wiki/Foo_(bar)) now');
    expect(r.urls).toEqual(['https://en.wikipedia.org/wiki/Foo_(bar)']);
    expect(r.text).toBe('See https://en.wikipedia.org/wiki/Foo_(bar) now');
  });

  it('collapses blank line runs', () => {
    const r = renderMarkdown('a\n\n\n\nb');
    expect(r.text).toBe('a\n\nb');
  });

  it('keeps a lone bullet line', () => {
    const r = renderMarkdown('- ');
    expect(r.text).toBe('•');
  });

  it('extracts an image reference as an attachment instead of text', () => {
    const r = renderMarkdown('# Launch\n\n![screenshot](https://cdn.example.com/a.png)');
    expect(r.text).toBe('Launch');
    expect(r.images).toEqual([{ url: 'https://cdn.example.com/a.png' }]);
    expect(r.char_count).toBe([...r.text].length);
  });

  it('drops the alt text from an inline image reference and keeps the rest of the line', () => {
    const r = renderMarkdown('Before ![alt text](https://cdn.example.com/b.png) after');
    expect(r.text).toBe('Before  after');
    expect(r.images.map((i) => i.url)).toEqual(['https://cdn.example.com/b.png']);
  });

  it('does not count an image URL as a link-card URL', () => {
    const r = renderMarkdown('Text ![x](https://cdn.example.com/c.png)');
    expect(r.urls).toEqual([]);
    expect(r.has_link_card).toBe(false);
    expect(r.link_url).toBeNull();
  });

  it('lets an image win over a link card and reports the dropped URL', () => {
    const r = renderMarkdown('Read [docs](https://example.com/docs) ![x](https://cdn.example.com/d.png)');
    expect(r.text).toBe('Read https://example.com/docs');
    expect(r.urls).toEqual(['https://example.com/docs']);
    expect(r.has_link_card).toBe(false);
    expect(r.link_url).toBeNull();
    expect(r.dropped_link_url).toBe('https://example.com/docs');
  });

  it('reports every image reference in order', () => {
    const r = renderMarkdown('![a](https://cdn.example.com/1.png)\n\n![b](https://cdn.example.com/2.png)');
    expect(r.images).toEqual([
      { url: 'https://cdn.example.com/1.png' },
      { url: 'https://cdn.example.com/2.png' },
    ]);
  });

  it('accepts an image title suffix and trailing punctuation', () => {
    const r = renderMarkdown('![a](https://cdn.example.com/e.png "a title")');
    expect(r.images).toEqual([{ url: 'https://cdn.example.com/e.png' }]);
  });

  it('leaves plain text and link-card posts untouched by the image path', () => {
    const r = renderMarkdown('Just text with https://example.com/x');
    expect(r.images).toEqual([]);
    expect(r.dropped_link_url).toBeNull();
    expect(r.has_link_card).toBe(true);
  });
});

describe('splitMarkdownFile', () => {
  it('splits multiple posts on --- separators', () => {
    const file = ['# Post one', '---', '# Post two'].join('\n');
    const result = splitMarkdownFile(file);
    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]!.markdown).toBe('# Post one');
    expect(result.posts[1]!.markdown).toBe('# Post two');
  });

  it('parses per-post frontmatter with scheduled_at', () => {
    const file = [
      '---',
      'scheduled_at: 2026-11-01T09:00:00Z',
      '---',
      'Hello',
      '---',
      'World',
    ].join('\n');
    const result = splitMarkdownFile(file);
    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]!.scheduled_at).toBe('2026-11-01T09:00:00Z');
    expect(result.posts[0]!.markdown).toBe('Hello');
    expect(result.posts[1]!.scheduled_at).toBeUndefined();
  });

  it('normalizes date-only and space-separated scheduled_at', () => {
    const { data } = parseFrontmatter(['---', 'scheduled_at: 2026-11-01 09:00', '---', 'x']);
    expect(data['scheduled_at']).toBe('2026-11-01 09:00');
    const { data: d2 } = parseFrontmatter(['---', 'when: "2026-11-01"', '---', 'x']);
    expect(d2['when']).toBe('2026-11-01');
  });

  it('carries an optional first_comment from frontmatter', () => {
    const file = [
      '---',
      'scheduled_at: 2026-11-01T09:00:00Z',
      'first_comment: The link is in the comments.',
      '---',
      'Body',
      '---',
      'No comment here',
    ].join('\n');
    const result = splitMarkdownFile(file);
    expect(result.posts[0]!.first_comment).toBe('The link is in the comments.');
    expect(result.posts[1]!.first_comment).toBeUndefined();
  });

  it('accepts the firstComment alias and expands \\n escapes', () => {
    const file = [
      '---',
      'firstComment: Line one\\nLine two',
      '---',
      'Body',
      '---',
      '---',
      'first_comment:   ',      '---',
      'Body two',
    ].join('\n');
    const result = splitMarkdownFile(file);
    expect(result.posts[0]!.first_comment).toBe('Line one\nLine two');
    // A blank first_comment means "no comment", not an empty one.
    expect(result.posts[1]!.first_comment).toBeUndefined();
  });

  it('does not treat the bare `comment` key as a first comment', () => {
    const file = [
      '---',
      'comment: internal note, never publish this',
      '---',
      'Body',
    ].join('\n');
    const result = splitMarkdownFile(file);
    expect(result.posts[0]!.first_comment).toBeUndefined();
  });

  it('reads an optional image reference from frontmatter', () => {
    const file = [
      '---',
      'scheduled_at: 2026-11-01T09:00:00Z',
      'image: https://cdn.example.com/hero.png',
      '---',
      'Hello',
      '---',
      '---',
      'image_url: "https://cdn.example.com/two.png"',
      '---',
      'World',
      '---',
      'No image here',
    ].join('\n');
    const result = splitMarkdownFile(file);
    expect(result.posts).toHaveLength(3);
    expect(result.posts[0]!.image).toBe('https://cdn.example.com/hero.png');
    expect(result.posts[0]!.markdown).toBe('Hello');
    expect(result.posts[1]!.image).toBe('https://cdn.example.com/two.png');
    expect(result.posts[1]!.markdown).toBe('World');
    expect(result.posts[2]!.image).toBeUndefined();
    expect(result.posts[2]!.markdown).toBe('No image here');
  });

  it('ignores an empty frontmatter image', () => {
    const { data } = parseFrontmatter(['---', 'image:', '---', 'x']);
    expect(extractImage(data)).toBeUndefined();
  });

  it('warns when a leading --- is consumed as a separator with no closing fence', () => {
    const result = splitMarkdownFile('---\n\n# Just one post');
    expect(result.posts).toHaveLength(1);
    expect(result.warnings.join('\n')).toContain('empty first section');
  });

  it('warns when a --- block swallows body text as frontmatter', () => {
    const result = splitMarkdownFile(['---', '# One', '---', '# Two'].join('\n'));
    expect(result.warnings.join('\n')).toContain('not `key: value` frontmatter');
  });

  it('keeps an escaped --- line inside one post body instead of splitting', () => {
    const result = splitMarkdownFile(['# One', '\\---', 'still one post'].join('\n'));
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]!.markdown).toBe('# One\n\\---\nstill one post');
    expect(renderMarkdown(result.posts[0]!.markdown).text).toBe('One\n---\nstill one post');
  });

  it('warns about an empty section between separators', () => {
    const result = splitMarkdownFile(['---', '---', '---', '# Two'].join('\n'));
    expect(result.posts).toHaveLength(1);
    expect(result.warnings.join('\n')).toContain('empty post section');
  });
});

// A first comment is not a second renderer: the worker and the web preview call
// `renderMarkdown` on the comment Markdown exactly like the post body (see
// apps/worker/test/first-comment.test.ts for the payload-level parity test).
describe('first-comment rendering', () => {
  it('uses the same lossy rules as a post body', () => {
    const md = '# The link\n\nRead **[docs](https://example.com/a)**.\n\n- #tag';
    expect(renderMarkdown(md).text).toBe('The link\n\nRead https://example.com/a.\n\n• #tag');
  });

  it('has a LinkedIn comment cap well under the post cap', () => {
    expect(LINKEDIN_MAX_COMMENT_CHARS).toBe(1250);
    expect(LINKEDIN_MAX_COMMENT_CHARS).toBeLessThan(LINKEDIN_MAX_CHARS);
    expect(renderMarkdown('x'.repeat(1251)).char_count).toBe(1251);
  });
});

describe('toLittleText', () => {
  it('escapes reserved characters but keeps hashtags and mentions', () => {
    const out = toLittleText('#tag @name (parens)');
    expect(out).toBe('#tag @name \\(parens\\)');
  });
});

describe('normalizeScheduledAt', () => {
  it('converts every accepted form to millisecond-precision UTC ISO', () => {
    // Offsets must resolve to the true UTC instant (a raw string compare would
    // place them hours early or late); whole-minute Z strings gain .000.
    expect(normalizeScheduledAt('2026-12-01T00:00:00-05:00')).toBe('2026-12-01T05:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01T09:00:00+05:00')).toBe('2026-12-01T04:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01T09:00:00Z')).toBe('2026-12-01T09:00:00.000Z');
  });

  it('treats zone-less values as UTC', () => {
    expect(normalizeScheduledAt('2026-12-01T09:00')).toBe('2026-12-01T09:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01 09:00')).toBe('2026-12-01T09:00:00.000Z');
    expect(normalizeScheduledAt('2026-12-01')).toBe('2026-12-01T00:00:00.000Z');
  });

  it('returns null for values that parse to NaN', () => {
    expect(normalizeScheduledAt('not-a-date')).toBeNull();
    expect(normalizeScheduledAt('   ')).toBeNull();
  });
});
