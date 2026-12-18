import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PostPreviewCard,
  authorInitials,
  postTimelineLabel,
} from '../src/components/PostPreviewCard';
import { Preview } from '../src/components/Preview';
import { LINKEDIN_MAX_CHARS } from '@linkedin-poster/render';
import { formatPostTime } from '../src/api';

/** Local wall-clock time as UTC ISO, so the displayed time is timezone-independent. */
function localISO(year: number, month: number, day: number, hour: number, minute: number): string {
  return new Date(year, month - 1, day, hour, minute).toISOString();
}

describe('PostPreviewCard', () => {
  it('renders author row, exact text, full-width image, link card and first comment', () => {
    const html = renderToStaticMarkup(
      <PostPreviewCard
        authorName="Jane Smith"
        text={'Line one\nLine two'}
        imageUrl="https://example.com/pic.png"
        hasLinkCard
        linkUrl="https://example.com/article"
        status="POSTED"
        scheduledAt={localISO(2026, 12, 17, 11, 0)}
        postedAt={localISO(2026, 12, 17, 11, 0)}
        firstComment="Read the full story: https://example.com"
      />,
    );

    // Author row: initials avatar (decorative), name and LinkedIn timeline.
    expect(html).toContain('>JS<');
    expect(html).toContain('aria-hidden="true">JS<');
    expect(html).toContain('>Jane Smith<');
    expect(html).toContain('Posted 17 Dec, 11:00');

    // Exact text with its line break preserved.
    expect(html).toContain('Line one\nLine two');

    // The attached image is rendered (the bug: posted history never showed it).
    expect(html).toMatch(/<img[^>]*class="li-post-image"[^>]*src="https:\/\/example\.com\/pic\.png"[^>]*alt="Image attachment"/);

    // Link card block with host title and URL.
    expect(html).toContain('li-link-card');
    expect(html).toContain('>example.com<');

    // First comment row under the post.
    expect(html).toContain('li-comment');
    expect(html).toContain('Read the full story: https://example.com');
  });

  it('shows the scheduled time for a pending post and falls back to "You" without a name', () => {
    const html = renderToStaticMarkup(
      <PostPreviewCard
        text="Pending body"
        status="PENDING"
        scheduledAt={localISO(2026, 12, 17, 11, 0)}
      />,
    );

    expect(html).toContain('Scheduled 17 Dec, 11:00');
    expect(html).toContain('>You<');
    expect(html).toContain('>Y<');
    expect(html).not.toContain('li-post-image');
    expect(html).not.toContain('li-link-card');
    expect(html).not.toContain('li-comment');
  });

  it('renders the empty-state placeholder for a blank compose preview', () => {
    const html = renderToStaticMarkup(
      <PostPreviewCard text="" placeholder="Nothing to preview yet" status="PENDING" />,
    );
    expect(html).toContain('Nothing to preview yet');
    expect(html).toContain('li-post-text empty');
  });

  it('does not render a link card for a non-http(s) link URL', () => {
    const html = renderToStaticMarkup(
      <PostPreviewCard text="body" hasLinkCard linkUrl="javascript:alert(1)" />,
    );
    expect(html).not.toContain('li-link-card');
    expect(html).not.toContain('javascript:alert(1)');
  });
});

describe('PostPreviewCard helpers', () => {
  it('derives initials from the display name', () => {
    expect(authorInitials('Jane Smith')).toBe('JS');
    expect(authorInitials('jane van der smith')).toBe('JS');
    expect(authorInitials('Jane')).toBe('J');
    expect(authorInitials('  ')).toBe('?');
  });

  it('formats timelines for posted vs scheduled posts', () => {
    const iso = localISO(2026, 12, 17, 11, 0);
    expect(postTimelineLabel({ status: 'POSTED', postedAt: iso })).toBe('Posted 17 Dec, 11:00');
    expect(postTimelineLabel({ status: 'PENDING', scheduledAt: iso })).toBe(
      'Scheduled 17 Dec, 11:00',
    );
    expect(postTimelineLabel({ status: 'FAILED' })).toBe('Not published');
  });

  it('formats local post times deterministically and tolerates missing/invalid input', () => {
    expect(formatPostTime(localISO(2026, 12, 17, 11, 0))).toBe('17 Dec, 11:00');
    expect(formatPostTime(null)).toBe('');
    expect(formatPostTime('not-a-date')).toBe('');
  });
});

describe('compose Preview', () => {
  const scheduledAt = localISO(2026, 12, 18, 9, 0);

  it('uses the LinkedIn card for text, image and first comment with the char count', () => {
    const markdown =
      'Hello **world**\n\n![shot](https://example.com/pic.png)';
    const html = renderToStaticMarkup(
      <Preview
        markdown={markdown}
        authorName="Jane Smith"
        scheduledAt={scheduledAt}
        firstComment="First comment text"
      />,
    );

    expect(html).toContain('li-card');
    expect(html).toContain('Jane Smith');
    expect(html).toContain('Scheduled 18 Dec, 09:00');
    expect(html).toContain('Hello world');
    expect(html).toContain('src="https://example.com/pic.png"');
    expect(html).toContain('First comment text');
    expect(html).toContain(`/ ${LINKEDIN_MAX_CHARS} characters`);
  });

  it('shows a link card when the post has a single URL and no image', () => {
    const html = renderToStaticMarkup(
      <Preview markdown="Read this: https://example.com/post" scheduledAt={scheduledAt} />,
    );
    expect(html).toContain('class="li-link-card"');
    expect(html).toContain('>example.com<');
  });

  it('keeps the dropped-link hint and multi-image error as notes beside the card', () => {
    const html = renderToStaticMarkup(
      <Preview
        markdown={'![one](https://example.com/1.png)\n\n![two](https://example.com/2.png)\n\nhttps://example.com/link'}
        scheduledAt={scheduledAt}
      />,
    );

    expect(html).toContain('2 image references found');
    expect(html).toContain('Link card dropped');
    expect(html).not.toContain('class="li-link-card"');
  });

  it('suppresses the link card when a frontmatter image is present (image wins)', () => {
    const html = renderToStaticMarkup(
      <Preview
        markdown="Read this: https://example.com/post"
        imageUrl="https://example.com/pic.png"
        scheduledAt={scheduledAt}
      />,
    );

    expect(html).toContain('src="https://example.com/pic.png"');
    expect(html).not.toContain('class="li-link-card"');
    expect(html).toContain('Link card dropped');
    expect(html).toContain('https://example.com/post');
  });
});
