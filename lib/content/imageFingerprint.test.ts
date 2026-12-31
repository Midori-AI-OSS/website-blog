import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { groupPostsIntoArchivePeriods } from '@/lib/blog/archive';
import { preparePostMarkdown } from '@/lib/markdown/postMarkdown';
import { GET as getBlogImage } from '../../app/api/blog-images/[...path]/route';
import { imageByteCache } from './imageByteCache.server';
import {
  fingerprintArchivePeriods,
  fingerprintImageSource,
  fingerprintLoreGameGroups,
  fingerprintPostImages,
  getFileFingerprint,
  getFingerprintedPlaceholderImageUrl,
  tryFingerprintImageSource,
} from './imageFingerprint.server';
import { POST_COVER_PLACEHOLDER_IMAGE, transformPostImageUrl } from './imageUrl';

let testDirectory = '';

beforeEach(async () => {
  testDirectory = await mkdtemp(join(tmpdir(), 'website-blog-image-fingerprint-'));
  imageByteCache.clear();
});

afterEach(async () => {
  if (testDirectory) await rm(testDirectory, { recursive: true, force: true });
});

describe('image fingerprints and image response caching', () => {
  test('resolves archive artwork and reserves landscape and placeholder portrait dimensions', async () => {
    const periods = groupPostsIntoArchivePeriods([
      { filename: '2026-05-07.md', metadata: { title: 'Landscape' }, content: '', rawMarkdown: '' },
      {
        filename: '0005-02-07.md',
        metadata: { title: 'Portrait placeholder' },
        content: '',
        rawMarkdown: '',
      },
    ]);
    const [landscape, portrait] = await fingerprintArchivePeriods(periods);
    expect(landscape?.coverImageUrl).toMatch(
      /\/api\/blog-images\/years\/2026\/may.png\?v=[a-f0-9]{64}/,
    );
    expect(landscape?.coverDimensions).toEqual({ width: 1448, height: 1086 });
    expect(portrait?.coverImageUrl).toMatch(/\/api\/blog-images\/placeholder.png\?v=[a-f0-9]{64}/);
    expect(portrait?.coverDimensions).toEqual({ width: 1024, height: 1536 });
    expect(portrait?.imageCandidates).toHaveLength(1);
  });

  test('resolves missing monthly artwork from the next available year before rendering', async () => {
    const periods = groupPostsIntoArchivePeriods([
      {
        filename: '2028-05-07.md',
        metadata: { title: 'Earlier year artwork' },
        content: '',
        rawMarkdown: '',
      },
    ]);
    const [period] = await fingerprintArchivePeriods(periods);
    expect(period?.coverImageUrl).toContain('/years/2027/may.png?v=');
    expect(period?.coverDimensions?.width).toBeGreaterThan(0);
    expect(period?.imageCandidates?.some((url) => url.includes('/years/2028/'))).toBe(false);
  });
  test('recomputes a SHA-256 fingerprint after an in-place image edit', async () => {
    const filepath = join(testDirectory, 'edited.png');
    await writeFile(filepath, 'initial image bytes');
    const initialFingerprint = await getFileFingerprint(filepath);

    await writeFile(filepath, 'updated image bytes');
    const future = new Date(Date.now() + 2000);
    await utimes(filepath, future, future);
    const updatedFingerprint = await getFileFingerprint(filepath);

    expect(initialFingerprint).toBe(
      createHash('sha256').update('initial image bytes').digest('hex'),
    );
    expect(updatedFingerprint).toBe(
      createHash('sha256').update('updated image bytes').digest('hex'),
    );
    expect(updatedFingerprint).not.toBe(initialFingerprint);
  });

  test('returns the immutable one-year policy on filesystem and in-memory byte-cache responses', async () => {
    const filepath = join(process.cwd(), 'public/blog/2026-05-07.png');
    const imageBytes = await readFile(filepath);
    const fingerprint = createHash('sha256').update(imageBytes).digest('hex');
    const requestUrl = `http://localhost/api/blog-images/2026-05-07.png?v=${fingerprint}`;
    const params = { params: Promise.resolve({ path: ['2026-05-07.png'] }) };

    const first = await getBlogImage(new NextRequest(requestUrl), params);
    const second = await getBlogImage(new NextRequest(requestUrl), params);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(first.headers.get('Cache-Control')).toBe(second.headers.get('Cache-Control'));
    expect(first.headers.get('Content-Type')).toBe(second.headers.get('Content-Type'));
  });

  test('requires one well-formed content fingerprint and returns no-store errors', async () => {
    const request = async (search: string) =>
      getBlogImage(new NextRequest(`http://localhost/api/blog-images/2026-05-07.png${search}`), {
        params: Promise.resolve({ path: ['2026-05-07.png'] }),
      });

    const missing = await request('');
    const empty = await request('?v=');
    const malformed = await request('?v=abc');
    const repeated = await request(`?v=${'a'.repeat(64)}&v=${'a'.repeat(64)}`);

    for (const response of [missing, empty, malformed, repeated]) {
      expect(response.status).toBe(400);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  test('rejects stale fingerprints and returns 404 for missing files', async () => {
    const stale = await getBlogImage(
      new NextRequest(`http://localhost/api/blog-images/2026-05-07.png?v=${'0'.repeat(64)}`),
      { params: Promise.resolve({ path: ['2026-05-07.png'] }) },
    );
    const missingFile = await getBlogImage(
      new NextRequest(`http://localhost/api/blog-images/2026-01-01.png?v=${'a'.repeat(64)}`),
      { params: Promise.resolve({ path: ['2026-01-01.png'] }) },
    );

    expect(stale.status).toBe(409);
    expect(stale.headers.get('Cache-Control')).toBe('no-store');
    expect(missingFile.status).toBe(404);
  });

  test('replaces an un-fingerprintable cover and token with the fingerprinted placeholder', async () => {
    const placeholder = await getFingerprintedPlaceholderImageUrl();
    const placeholderSource = placeholder.replace('/api/blog-images/', '/blog/');
    const content = '{{image: /lore/missing-image-for-fingerprint-test.png}}';
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(
        fingerprintImageSource('/blog/missing-image-for-fingerprint-test.png'),
      ).rejects.toThrow('missing-image-for-fingerprint-test.png');

      const post = await fingerprintPostImages({
        filename: 'missing-image-test.md',
        metadata: {
          title: 'Missing image test',
          cover_image: '/blog/missing-image-for-fingerprint-test.png',
        },
        content,
        rawMarkdown: content,
      });

      expect(post.metadata.cover_image).toBe(placeholderSource);
      const placeholderApiUrl = transformPostImageUrl(placeholder);
      const renderedMarkdown = preparePostMarkdown(post.content);
      expect(renderedMarkdown).toContain(`![Image fallback](${placeholderApiUrl})`);
      expect(renderedMarkdown).not.toContain('{{image:');
      expect(post.content).not.toContain('/api/lore-images/missing-image-for-fingerprint-test.png');
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  test('renders a missing Lore token as Markdown with the fingerprinted cover fallback', async () => {
    const coverPath = '/lore/luna-lux-maboroshi.png';
    const coverBytes = await readFile(join(process.cwd(), 'public', coverPath));
    const coverFingerprint = createHash('sha256').update(coverBytes).digest('hex');
    const content = '{{image: /lore/missing-image-for-fingerprint-test.png}}';
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});

    try {
      const post = await fingerprintPostImages({
        filename: 'missing-lore-image-test.md',
        metadata: { title: 'Missing Lore image test', cover_image: coverPath },
        content,
        rawMarkdown: content,
      });

      expect(post.content).toContain(
        `![Image fallback](/api/lore-images/luna-lux-maboroshi.png?v=${coverFingerprint})`,
      );
      expect(post.content).not.toContain('{{image:');
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  test('adds the content fingerprint to ordinary Markdown image links', async () => {
    const filepath = join(process.cwd(), 'public/blog/placeholder.png');
    const imageBytes = await readFile(filepath);
    const fingerprint = createHash('sha256').update(imageBytes).digest('hex');
    const content = `![Placeholder](${POST_COVER_PLACEHOLDER_IMAGE})`;
    const post = await fingerprintPostImages({
      filename: 'markdown-image-test.md',
      metadata: { title: 'Markdown image test' },
      content,
      rawMarkdown: content,
    });

    expect(post.content).toBe(`![Placeholder](${POST_COVER_PLACEHOLDER_IMAGE}?v=${fingerprint})`);
  });

  test('omits a species photo when fingerprinting fails so the initials fallback can render', async () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const photo = await tryFingerprintImageSource(
        '/lore/species-photos/missing-image-for-fingerprint-test.png',
        'species photo',
      );

      expect(photo).toBeUndefined();
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  test('fingerprints stable Blog archive artwork with a one-year policy', async () => {
    const filepath = join(process.cwd(), 'public/blog/years/2026/may.png');
    const imageBytes = await readFile(filepath);
    const fingerprint = createHash('sha256').update(imageBytes).digest('hex');
    const response = await getBlogImage(
      new NextRequest(`http://localhost/api/blog-images/years/2026/may.png?v=${fingerprint}`),
      { params: Promise.resolve({ path: ['years', '2026', 'may.png'] }) },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
  });

  test('populates coverDimensions and imageDimensions for fingerprinted post images', async () => {
    const content = [
      '{{image: /shared/2026-12-16/wrapped-gift.png}}',
      '{{image: /shared/2026-12-25/nova-third-chair-hovering-tour.png}}',
    ].join('\n\n');

    const post = await fingerprintPostImages({
      filename: 'dims-test.md',
      metadata: {
        title: 'Dimensions test',
        cover_image: '/blog/2026-12-16.png',
      },
      content,
      rawMarkdown: content,
    });

    expect(post.coverDimensions).toEqual({ width: 1672, height: 941 });
    expect(post.imageDimensions).toBeDefined();
    const entries = Object.entries(post.imageDimensions ?? {});
    expect(
      entries.some(
        ([key, d]) => key.includes('wrapped-gift.png?v=') && d.width === 941 && d.height === 1671,
      ),
    ).toBe(true);
    expect(
      entries.some(
        ([key, d]) =>
          key.includes('nova-third-chair-hovering-tour.png?v=') &&
          d.width === 1672 &&
          d.height === 941,
      ),
    ).toBe(true);
  });

  test('populates game.coverDimensions in fingerprintLoreGameGroups', async () => {
    const [group] = await fingerprintLoreGameGroups([
      {
        game: {
          slug: 'test-game',
          title: 'Test Game',
          summary: 'Summary',
          coverImage: '/lore/luna-lux-maboroshi.png',
          povsEnabled: true,
          fullStoryPov: 'luna',
        },
        posts: [],
        characters: [],
      },
    ]);

    expect(group?.game.coverImage).toContain('/lore/luna-lux-maboroshi.png?v=');
    expect(group?.game.coverDimensions?.width).toBeGreaterThan(0);
    expect(group?.game.coverDimensions?.height).toBeGreaterThan(0);
  });
});
