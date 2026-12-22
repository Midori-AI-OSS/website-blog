import { describe, expect, test } from 'bun:test';
import {
  blogRendererTestPost,
  loreRendererTestPost,
  loreTtsTestPost,
} from '@/lib/content/test-posts';
import { TTS_OFFSET_UNIT } from './contract';
import {
  deriveSpeechDocument,
  hashSpeechDocument,
  serializeSpeechDocumentForHash,
} from './speechDocument';

describe('deriveSpeechDocument', () => {
  test('keeps rendered prose while excluding non-spoken structures', () => {
    const document = deriveSpeechDocument(`
> **Disclaimer:** Standard opening copy.
> It spans lines.

# Hidden heading

First **paragraph** with "dialogue", <thinking>a thought</thinking>, <celestial>language</celestial>, and [a link](/x). It drops \`inline()\`.

> A retained quote.

- First list item.
- Second list item with ![an image](/image.png).

| Hidden | Table |
| --- | --- |
| no | speech |

\`\`\`ts
const hidden = true;
\`\`\`

\`\`\`layerone
*DIGITAL*   SIGNAL
ONLINE
\`\`\`

![Hidden image alt](/image.png)

{{speciescard: lore/w-e-a-v-e}}
`);

    expect(document.text).toBe(
      'First paragraph with "dialogue", a thought, "language", and a link. It drops inline(). A retained quote. First list item. Second list item with . DIGITAL SIGNAL ONLINE',
    );
    expect(
      document.paragraphs.map((paragraph) => document.text.slice(paragraph.start, paragraph.end)),
    ).toEqual([
      'First paragraph with "dialogue", a thought, "language", and a link. It drops inline().',
      'A retained quote.',
      'First list item.',
      'Second list item with .',
      'DIGITAL SIGNAL ONLINE',
    ]);
    expect(document.paragraphs.at(-1)?.kind).toBe('layerone');
  });

  test('omits raw and fingerprinted lore and shared image tokens from speech and hashing', async () => {
    const fingerprint = 'a'.repeat(64);
    const raw = deriveSpeechDocument(
      'Before. {{image: /lore/story-cover.png}} Middle. {{image: /shared/the-story-luna-midori/scene-image.webp}} After.',
    );
    const fingerprinted = deriveSpeechDocument(
      `Before. {{image: /lore/story-cover.png?v=${fingerprint}}} Middle. {{image: /shared/the-story-luna-midori/scene-image.webp?v=${fingerprint}}} After.`,
    );

    expect(raw.text).toBe('Before. Middle. After.');
    expect(fingerprinted.text).toBe(raw.text);
    for (const document of [raw, fingerprinted]) {
      expect(document.text).not.toContain('/lore/story-cover.png');
      expect(document.text).not.toContain('/shared/the-story-luna-midori/scene-image.webp');
      expect(document.text).not.toContain('story cover');
      expect(document.text).not.toContain('scene image');
    }
    expect(await hashSpeechDocument(raw)).toBe(await hashSpeechDocument(fingerprinted));
  });

  test('keeps adjacent Lore TTS fixture speech while omitting its rendered image details', () => {
    const source = loreTtsTestPost.rawMarkdown || loreTtsTestPost.content;
    const before = 'This sentence stays audible before the image.';
    const after = 'This sentence stays audible after the image.';
    const document = deriveSpeechDocument(source);

    expect(source).toContain(`${before}\n\n{{image: /lore/placeholder.png}}\n\n${after}`);
    expect(document.text).toContain(`${before} ${after}`);
    expect(document.text).not.toContain('/lore/placeholder.png');
    expect(document.text).not.toContain('placeholder');
    expect(document.text).toContain('We understand these Celestial words.');
    expect(document.text).toContain('We understand these Abyssal words.');
  });

  test('removes every asterisk from spoken prose and Layer One text', () => {
    const document = deriveSpeechDocument(
      'Prose \\*signal\\* and 2 \\* 3.\n\n```layerone\n*stay* *not yet*\n```',
    );

    expect(document.text).toBe('Prose signal and 2 3. stay not yet');
    expect(document.text).not.toContain('*');
    expect(
      document.paragraphs.map((paragraph) => document.text.slice(paragraph.start, paragraph.end)),
    ).toEqual(['Prose signal and 2 3.', 'stay not yet']);
    expect(document.paragraphs.at(-1)?.kind).toBe('layerone');
  });

  test('normalizes all retained whitespace to single ASCII spaces and rendered punctuation', () => {
    const document = deriveSpeechDocument('One\tline — “quoted.”\ncontinued.\n\nNext\u00a0line.');

    expect(document.text).toBe('One line - "quoted." continued. Next line.');
    expect(document.paragraphs).toEqual([
      { start: 0, end: 31, kind: 'prose' },
      { start: 32, end: 42, kind: 'prose' },
    ]);
  });

  test('uses UTF-16 code-unit paragraph offsets for astral Unicode', () => {
    const document = deriveSpeechDocument('Launch 🚀 now.\n\nSecond 🧡 paragraph.');

    expect(document.offset_unit).toBe(TTS_OFFSET_UNIT);
    expect(document.text).toBe('Launch 🚀 now. Second 🧡 paragraph.');
    expect(document.paragraphs).toEqual([
      { start: 0, end: 14, kind: 'prose' },
      { start: 15, end: 35, kind: 'prose' },
    ]);
    expect(
      document.paragraphs.map((paragraph) => document.text.slice(paragraph.start, paragraph.end)),
    ).toEqual(['Launch 🚀 now.', 'Second 🧡 paragraph.']);
  });

  test('maps fictional-language ranges through formatting and UTF-16 text normalization', () => {
    const document = deriveSpeechDocument(
      'Launch <abyssal:R>**deep** `signal` 🚀 — clear.</abyssal:R> now.',
    );
    const expectedPhrase = 'deep signal 🚀 - clear.';
    const start = document.text.indexOf(expectedPhrase);

    expect(document.text).toBe('Launch "deep signal 🚀 - clear." now.');
    expect(document.language_spans).toEqual([
      {
        start,
        end: start + expectedPhrase.length,
        language: 'abyssal',
        understood: true,
      },
    ]);
    expect(document.text.slice(start, start + expectedPhrase.length)).toBe(expectedPhrase);
  });

  test('uses the innermost fictional language mode for nested tags', () => {
    const document = deriveSpeechDocument(
      '<celestial>outer <abyssal:R>inner</abyssal:R> end</celestial>',
    );

    expect(document.text).toBe('"outer "inner" end"');
    expect(
      document.language_spans.map((span) => ({
        text: document.text.slice(span.start, span.end),
        language: span.language,
        understood: span.understood,
      })),
    ).toEqual([
      { text: 'outer "', language: 'celestial', understood: false },
      { text: 'inner', language: 'abyssal', understood: true },
      { text: '" end', language: 'celestial', understood: false },
    ]);
  });

  test('speaks inline code as its literal value alongside other prose', () => {
    const document = deriveSpeechDocument(
      'Cast `spells` and `statements` should be spoken. `spells` and `statements` should be spoken.',
    );

    expect(document.text).toBe(
      'Cast spells and statements should be spoken. spells and statements should be spoken.',
    );
    expect(
      document.paragraphs.map((paragraph) => document.text.slice(paragraph.start, paragraph.end)),
    ).toEqual([
      'Cast spells and statements should be spoken. spells and statements should be spoken.',
    ]);
  });

  test('only removes a disclaimer when it is the opening substantive block', () => {
    const document = deriveSpeechDocument(
      'Opening prose.\n\n> **Disclaimer:** This later quote is content.',
    );

    expect(document.text).toBe('Opening prose. Disclaimer: This later quote is content.');
  });

  test('produces stable SHA-256 content identities that include paragraph kinds', async () => {
    const prose = deriveSpeechDocument('Same text.');
    const layerone = deriveSpeechDocument('```layerone\nSame text.\n```');

    expect(serializeSpeechDocumentForHash(prose)).not.toBe(
      serializeSpeechDocumentForHash(layerone),
    );
    expect(await hashSpeechDocument(prose)).toMatch(/^[a-f0-9]{64}$/);
    expect(await hashSpeechDocument(prose)).toBe(await hashSpeechDocument(prose));
  });

  test('includes language and understanding mode in the content identity', async () => {
    const unknown = deriveSpeechDocument('<celestial>same phrase</celestial>');
    const understood = deriveSpeechDocument('<celestial:R>same phrase</celestial:R>');

    expect(unknown.text).toBe(understood.text);
    expect(serializeSpeechDocumentForHash(unknown)).not.toBe(
      serializeSpeechDocumentForHash(understood),
    );
    expect(await hashSpeechDocument(unknown)).not.toBe(await hashSpeechDocument(understood));
  });

  test('covers both hidden renderer fixtures with the same prose-first rules', () => {
    const blog = deriveSpeechDocument(blogRendererTestPost.content);
    const lore = deriveSpeechDocument(loreRendererTestPost.content);

    for (const document of [blog, lore]) {
      expect(document.text).not.toContain('opening fixture disclaimer');
      expect(document.text).not.toContain('Markdown Coverage');
      expect(document.text).not.toContain('THIS ORDINARY CODE MUST NOT BE SPOKEN');
      expect(document.text).not.toContain('*');
      expect(document.paragraphs.some((paragraph) => paragraph.kind === 'layerone')).toBe(true);
    }

    expect(blog.text).toContain('This blockquote should keep its contrast');
    expect(blog.text).toContain('short inline thinking');
    expect(blog.text).toContain('"text"');
    expect(blog.language_spans.some((span) => span.language === 'celestial')).toBe(true);
    expect(blog.language_spans.some((span) => span.language === 'abyssal' && span.understood)).toBe(
      true,
    );
    expect(lore.text).toContain('Dialogue should receive the lore dialogue treatment');
    expect(lore.text).toContain('inline private-style thought');
    expect(lore.text).not.toContain('speciescard');
    expect(lore.language_spans.some((span) => span.language === 'celestial')).toBe(true);
    expect(lore.language_spans.some((span) => span.language === 'abyssal' && span.understood)).toBe(
      true,
    );
  });
});
