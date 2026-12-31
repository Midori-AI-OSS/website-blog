import { describe, expect, test } from 'bun:test';

import {
  POST_COVER_PLACEHOLDER_IMAGE,
  resolvePostCoverImageUrl,
  toLoreImageApiUrl,
  toPostImageApiUrl,
  transformPostImageUrl,
  withImageTier,
} from './imageUrl';

describe('imageUrl', () => {
  test('does not build an image API URL without a content fingerprint', () => {
    expect(transformPostImageUrl('/blog/2026-05-07.png')).toBe('/blog/2026-05-07.png');
    expect(transformPostImageUrl('/lore/story cover.png')).toBe('/lore/story cover.png');
    expect(toPostImageApiUrl('/lore/story.png')).toBeNull();
    expect(toPostImageApiUrl('/shared/owner/story.png')).toBeNull();
  });

  test('preserves fingerprints when converting source URLs to image API routes', () => {
    const fingerprint = 'a'.repeat(64);
    expect(transformPostImageUrl(`/blog/2026-05-07.png?v=${fingerprint}`)).toBe(
      `/api/blog-images/2026-05-07.png?v=${fingerprint}`,
    );
    expect(transformPostImageUrl(`/lore/story%20cover.png?v=${fingerprint}`)).toBe(
      `/api/lore-images/story%20cover.png?v=${fingerprint}`,
    );
    expect(transformPostImageUrl(`/shared/owner/story%20cover.png?v=${fingerprint}`)).toBe(
      `/shared/owner/story%20cover.png?v=${fingerprint}`,
    );
    expect(toLoreImageApiUrl(`/lore/story cover.png?v=${fingerprint}`)).toBe(
      `/api/lore-images/story%20cover.png?v=${fingerprint}`,
    );
  });

  test('converts Lore and shared image-token paths but rejects unrelated paths', () => {
    const fingerprint = 'b'.repeat(64);
    expect(toPostImageApiUrl(`/lore/story.png?v=${fingerprint}`)).toBe(
      `/api/lore-images/story.png?v=${fingerprint}`,
    );
    expect(toPostImageApiUrl(`/shared/owner/story.png?v=${fingerprint}`)).toBe(
      `/api/shared-images/owner/story.png?v=${fingerprint}`,
    );
    expect(toPostImageApiUrl('/shared/owner')).toBeNull();
    expect(toPostImageApiUrl('/blog/2026-05-07.png')).toBeNull();
    expect(toPostImageApiUrl('https://example.com/story.png')).toBeNull();
  });

  test('uses the provided fingerprinted placeholder when a cover is missing or blank', () => {
    const placeholder = `/api/blog-images/placeholder.png?v=${'c'.repeat(64)}`;
    expect(resolvePostCoverImageUrl(undefined, placeholder)).toBe(placeholder);
    expect(resolvePostCoverImageUrl(null, placeholder)).toBe(placeholder);
    expect(resolvePostCoverImageUrl('   ', placeholder)).toBe(placeholder);
  });

  test('uses the provided placeholder for a local cover without a fingerprint', () => {
    const placeholder = `/api/blog-images/placeholder.png?v=${'d'.repeat(64)}`;
    expect(resolvePostCoverImageUrl('/lore/echo.png', placeholder)).toBe(placeholder);
  });

  test('keeps explicit cover paths and external URLs intact after normalization', () => {
    const fingerprint = 'a'.repeat(64);
    const placeholder = `/api/blog-images/placeholder.png?v=${fingerprint}`;
    expect(resolvePostCoverImageUrl(`/lore/echo.png?v=${fingerprint}`, placeholder)).toBe(
      `/api/lore-images/echo.png?v=${fingerprint}`,
    );
    expect(resolvePostCoverImageUrl('https://example.com/cover.png', placeholder)).toBe(
      'https://example.com/cover.png',
    );
    expect(POST_COVER_PLACEHOLDER_IMAGE).toBe('/blog/placeholder.png');
  });

  test('appends tier only to fingerprinted image API URLs', () => {
    const fp = 'e'.repeat(64);
    expect(withImageTier(`/api/blog-images/2026-12-16.png?v=${fp}`, 'tiny')).toBe(
      `/api/blog-images/2026-12-16.png?v=${fp}&tier=tiny`,
    );
    expect(withImageTier(`/api/lore-images/foo/bar.png?v=${fp}`, 'sm')).toBe(
      `/api/lore-images/foo/bar.png?v=${fp}&tier=sm`,
    );
    expect(withImageTier(`/api/shared-images/2026-12-16/wrapped-gift.png?v=${fp}`, 'md')).toBe(
      `/api/shared-images/2026-12-16/wrapped-gift.png?v=${fp}&tier=md`,
    );
    expect(withImageTier('/api/blog-images/2026-12-16.png', 'tiny')).toBe(
      '/api/blog-images/2026-12-16.png',
    );
    expect(withImageTier('/blog/years/2027/jul.png', 'tiny')).toBe('/blog/years/2027/jul.png');
    expect(withImageTier(`https://example.com/photo.png?v=${fp}`, 'tiny')).toBe(
      `https://example.com/photo.png?v=${fp}`,
    );
    expect(withImageTier('', 'tiny')).toBe('');
  });
});
