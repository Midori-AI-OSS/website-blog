import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { PostView } from './PostView';

const mockPost = {
  filename: '2099-12-31.md',
  metadata: {
    title: 'Future Dispatch',
    summary: 'A scheduled update.',
    tags: ['future'],
    author: 'Becca Kay',
    cover_image: '/blog/placeholder.png',
  },
  content: '# Hidden Body\n\nThis should stay hidden before publish day.',
  rawMarkdown: '# Hidden Body\n\nThis should stay hidden before publish day.',
};
const placeholderImageUrl = `/api/blog-images/placeholder.png?v=${'a'.repeat(64)}`;

function renderPostContent(content: string): string {
  return renderToStaticMarkup(
    <PostView
      post={{
        ...mockPost,
        filename: '2026-04-27.md',
        content,
        rawMarkdown: content,
      }}
      onClose={() => {}}
    />,
  );
}

function countDialogueSpans(html: string): number {
  return (html.match(/<span data-dialogue="true"/g) ?? []).length;
}

function countThinkingNodes(html: string): number {
  return (html.match(/<(?:span|div) data-thinking=/g) ?? []).length;
}

describe('PostView', () => {
  test('renders the placeholder cover when cover metadata is missing', () => {
    const html = renderToStaticMarkup(
      <PostView
        post={{
          ...mockPost,
          metadata: {
            ...mockPost.metadata,
            cover_image: undefined,
          },
        }}
        onClose={() => {}}
        placeholderImageUrl={placeholderImageUrl}
      />,
    );

    expect(html).toContain(placeholderImageUrl);
  });

  test('scheduled preview hides markdown content and shows teaser copy', () => {
    const html = renderToStaticMarkup(
      <PostView
        post={mockPost}
        onClose={() => {}}
        isScheduledPreview
        scheduledPublishDate="2099-12-31"
      />,
    );

    expect(html).toContain('Scheduled for December 31, 2099');
    expect(html).toContain('This post is already queued in the site');
    expect(html).not.toContain('This should stay hidden before publish day.');
  });

  test('renders lore navigation affordances when next/previous stories are provided', () => {
    const html = renderToStaticMarkup(
      <PostView
        post={mockPost}
        onClose={() => {}}
        postType="lore"
        placeholderImageUrl={placeholderImageUrl}
        previousStory={{
          href: '/lore/older',
          title: 'Past Chapter',
          summary: 'A prior moment.',
        }}
        nextStory={{
          href: '/lore/newer',
          title: 'Next Chapter',
          summary: 'A future moment.',
        }}
      />,
    );

    expect(html).toContain('Go back to past story');
    expect(html).toContain('Go to next story');
  });

  test('does not mount TTS requests before password-gated lore is unlocked', () => {
    const html = renderToStaticMarkup(
      <PostView post={mockPost} onClose={() => {}} postType="lore" ttsLocked />,
    );

    expect(html).toContain('Audio unlocks with this post');
    expect(html).not.toContain('Generate audio for this post');
  });

  test('styles balanced dialogue in prose', () => {
    const html = renderPostContent('She said "Hello there." and waved.');

    expect(countDialogueSpans(html)).toBe(1);
    expect(html).toContain('data-dialogue="true"');
  });

  test('keeps markdown formatting inside dialogue spans', () => {
    const html = renderPostContent('She said "**hi** [there](https://example.com)."');

    expect(countDialogueSpans(html)).toBe(1);
    expect(html).toContain('<strong>hi</strong>');
    expect(html).toContain('<a href="https://example.com">there</a>');
  });

  test('does not style dialogue inside blockquotes', () => {
    const html = renderPostContent('> "Do not style this."\n\n"Style this."');

    expect(countDialogueSpans(html)).toBe(1);
    expect(html).toContain('<blockquote>');
    expect(html).toContain('Do not style this.');
    expect(html).toContain('Style this.');
  });

  test('leaves unmatched quotes as plain text', () => {
    const html = renderPostContent('She said "unfinished and moved on.');

    expect(countDialogueSpans(html)).toBe(0);
    expect(html).toContain('&quot;unfinished and moved on.');
  });

  test('normalizes curly double quotes in prose', () => {
    const html = renderPostContent('He said “Hello there.”');

    expect(countDialogueSpans(html)).toBe(1);
    expect(html).not.toContain('“');
    expect(html).not.toContain('”');
  });

  test('normalizes em dashes in prose', () => {
    const html = renderPostContent('Quiet progress — steady results.');

    expect(html).toContain('Quiet progress - steady results.');
    expect(html).not.toContain('Quiet progress — steady results.');
  });

  test('does not normalize em dashes inside inline code', () => {
    const html = renderPostContent('Use `a—b` as the token.');

    expect(html).toContain('<code>a—b</code>');
  });

  test('ships readable inline TTS and Layer One highlight styles', () => {
    const html = renderPostContent('Normal prose.\n\n```layerone\nsignal\n```');

    expect(html).toContain('.tts-highlight--statement');
    expect(html).toContain('tts-watercolor 8s ease-in-out infinite alternate');
    expect(html).toContain('currentColor 75%');
    expect(html).toContain('pre.tts-layerone-active');
    expect(html).toContain('tts-layerone-switch-block 600ms');
    expect(html).toContain('--tts-layerone-red-alpha 10s');
    expect(html).toContain('@media (prefers-reduced-motion: reduce)');
    expect(html).not.toContain('::highlight(');
    expect(html).not.toContain('CSS.highlights');
  });

  test('renders inline thinking tags as styled content without showing tags', () => {
    const html = renderPostContent('Before <thinking>fuck</thinking> after.');

    expect(countThinkingNodes(html)).toBe(1);
    expect(html).toContain('data-thinking="inline"');
    expect(html).toContain('<span data-thinking="inline">fuck</span>');
    expect(html).toContain('fuck');
    expect(html).not.toContain('&lt;thinking&gt;');
    expect(html).not.toContain('&lt;/thinking&gt;');
  });

  test('renders thinking without the old trailing dot effect', () => {
    const html = renderPostContent('<thinking>No dot please.</thinking>');

    expect(countThinkingNodes(html)).toBe(1);
    expect(html).not.toContain('thinking-dot-pulse');
    expect(html).not.toContain('[data-thinking]::after');
  });

  test('keeps markdown formatting inside thinking tags', () => {
    const html = renderPostContent('<thinking>**bold** [link](https://example.com)</thinking>');

    expect(countThinkingNodes(html)).toBe(1);
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<a href="https://example.com">link</a>');
  });

  test('renders multi-paragraph thinking tags as a block', () => {
    const html = renderPostContent(
      '<thinking>\n\nFirst thought.\n\nSecond thought.\n\n</thinking>',
    );

    expect(countThinkingNodes(html)).toBe(1);
    expect(html).toContain('data-thinking="block"');
    expect(html).toContain('<p>First thought.</p>');
    expect(html).toContain('<p>Second thought.</p>');
  });

  test('keeps block-format thinking content when the closing tag is nested', () => {
    const html = renderPostContent(
      '<thinking>\nFirst thought.\n\nSecond thought.\n\nThird thought.\n</thinking>',
    );
    const thinkingBlock = html.match(/<span data-thinking="block">[\s\S]*?<\/span>/)?.[0] ?? '';

    expect(countThinkingNodes(html)).toBe(1);
    expect(thinkingBlock).toContain('<p>First thought.</p>');
    expect(thinkingBlock).toContain('<p>Second thought.</p>');
    expect(thinkingBlock).toContain('<p>Third thought.');
    expect((html.match(/First thought\.|Second thought\.|Third thought\./g) ?? []).length).toBe(3);
  });

  test('drops mismatched thinking tags while keeping readable text', () => {
    const html = renderPostContent('<thinking>Still readable.');

    expect(countThinkingNodes(html)).toBe(0);
    expect(html).toContain('Still readable.');
    expect(html).not.toContain('&lt;thinking&gt;');
  });

  test('renders basic celestial tag as styled span', () => {
    const html = renderPostContent('<celestial>Hello</celestial>');

    expect(html).toContain('data-lang="celestial"');
    expect(html).toContain('Hello');
    expect(html).not.toContain('&lt;celestial&gt;');
    expect(html).not.toContain('&lt;/celestial&gt;');
  });

  test('renders celestial reveal variant with data-reveal', () => {
    const html = renderPostContent('<celestial:R>Hover text</celestial:R>');

    expect(html).toContain('data-lang="celestial"');
    expect(html).toContain('data-reveal="true"');
    expect(html).toContain('data-reveal-content="true"');
    expect(html).toContain('Hover text');
    expect(html).not.toContain('&lt;celestial:R&gt;');
    expect(html).not.toContain('&lt;/celestial:R&gt;');
  });

  test('renders reveal typewriter animation CSS without font-family transitions', () => {
    const html = renderPostContent('<celestial:R>Hover text</celestial:R>');

    expect(html).toContain('[data-reveal-phase="backspace"]');
    expect(html).toContain('[data-reveal-phase="type"]');
    expect(html).toContain('[data-reveal-phase="reverse-backspace"]');
    expect(html).toContain('[data-reveal-phase="reverse-type"]');
    expect(html).toContain('var(--reveal-half) var(--reveal-steps) forwards');
    expect(html).toContain('[data-reveal-phase]::after');
    expect(html).not.toContain('transition:font-family');
  });

  test('renders basic abyssal tag as styled span', () => {
    const html = renderPostContent('<abyssal>Glitch</abyssal>');

    expect(html).toContain('data-lang="abyssal"');
    expect(html).toContain('Glitch');
    expect(html).not.toContain('&lt;abyssal&gt;');
    expect(html).not.toContain('&lt;/abyssal&gt;');
  });

  test('renders abyssal reveal variant with data-reveal', () => {
    const html = renderPostContent('<abyssal:R>Hover glitch</abyssal:R>');

    expect(html).toContain('data-lang="abyssal"');
    expect(html).toContain('data-reveal="true"');
    expect(html).toContain('data-reveal-content="true"');
    expect(html).toContain('Hover glitch');
    expect(html).not.toContain('&lt;abyssal:R&gt;');
    expect(html).not.toContain('&lt;/abyssal:R&gt;');
  });

  test('drops mismatched celestial closing tag but keeps text', () => {
    const html = renderPostContent('<celestial>Still readable');

    expect(html).not.toContain('<span data-lang="celestial"');
    expect(html).toContain('Still readable');
    expect(html).not.toContain('&lt;celestial&gt;');
  });

  test('drops mismatched abyssal closing tag but keeps text', () => {
    const html = renderPostContent('<abyssal>Still readable');

    expect(html).not.toContain('<span data-lang="abyssal"');
    expect(html).toContain('Still readable');
    expect(html).not.toContain('&lt;abyssal&gt;');
  });

  test('renders mixed celestial and abyssal in same paragraph', () => {
    const html = renderPostContent('<celestial>First</celestial> and <abyssal>Second</abyssal>');

    expect(html).toContain('data-lang="celestial"');
    expect(html).toContain('data-lang="abyssal"');
    expect(html).toContain('First');
    expect(html).toContain('Second');
  });

  test('preserves markdown formatting inside language tags', () => {
    const html = renderPostContent('<celestial>**bold** [link](https://example.com)</celestial>');

    expect(html).toContain('data-lang="celestial"');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<a href="https://example.com">link</a>');
  });
});
