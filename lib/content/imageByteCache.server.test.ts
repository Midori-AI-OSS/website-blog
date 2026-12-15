import { describe, expect, test } from 'bun:test';
import { IMAGE_BYTE_CACHE_MAX_TTL_MS, ImageByteCache } from './imageByteCache.server';

describe('ImageByteCache', () => {
  test('keeps entries for the fixed five-day lifetime', () => {
    const cache = new ImageByteCache();
    const createdAt = 1_000;
    cache.set(
      'blog/post.png:hash',
      { data: Buffer.from('image'), contentType: 'image/png' },
      createdAt,
    );

    expect(
      cache.get('blog/post.png:hash', createdAt + IMAGE_BYTE_CACHE_MAX_TTL_MS - 1),
    ).not.toBeNull();
    expect(cache.get('blog/post.png:hash', createdAt + IMAGE_BYTE_CACHE_MAX_TTL_MS)).toBeNull();
  });

  test('evicts least-recently-used entries when the configured byte bound is full', () => {
    const cache = new ImageByteCache(5);
    cache.set('first', { data: Buffer.from('123'), contentType: 'image/png' }, 0);
    cache.set('second', { data: Buffer.from('45'), contentType: 'image/png' }, 0);
    cache.get('first', 1);
    cache.set('third', { data: Buffer.from('67'), contentType: 'image/png' }, 1);

    expect(cache.get('first', 2)?.data.toString()).toBe('123');
    expect(cache.get('second', 2)).toBeNull();
    expect(cache.get('third', 2)?.data.toString()).toBe('67');
    expect(cache.sizeBytes).toBe(5);
  });
});
