import { afterEach, describe, expect, test } from 'bun:test';
import { TTS_CACHE_VERSION } from '@/lib/tts/contract';
import { GET } from './route';

const originalFetch = globalThis.fetch;
const contentHash = 'a'.repeat(64);
const packageHash = 'b'.repeat(64);
const params = { params: Promise.resolve({ type: 'lore', slug: 'chapter-one' }) };

function request(packageFingerprint = packageHash) {
  return new Request(
    `https://example.test/api/tts/manifest/lore/chapter-one?content_hash=${contentHash}&cache_version=${TTS_CACHE_VERSION}&package_hash=${packageFingerprint}`,
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('/api/tts/manifest/[type]/[slug]', () => {
  test('serves a finalized manifest with the immutable policy', async () => {
    globalThis.fetch = (async () =>
      new Response('{"package_hash":"' + packageHash + '"}', {
        headers: {
          'cache-control': 'public, max-age=31536000, immutable',
          'content-type': 'application/json',
        },
      })) as unknown as typeof fetch;

    const response = await GET(request(), params);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await response.json()).toEqual({ package_hash: packageHash });
  });

  test('keeps missing and mismatched package errors out of caches', async () => {
    globalThis.fetch = (async () =>
      new Response('{"detail":"Playback package fingerprint mismatch"}', {
        headers: { 'content-type': 'application/json' },
        status: 409,
      })) as unknown as typeof fetch;

    const response = await GET(request(), params);

    expect(response.status).toBe(409);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('rejects malformed package fingerprints before contacting TTS', async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response('unexpected');
    }) as unknown as typeof fetch;

    const response = await GET(request('bad'), params);

    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(called).toBe(false);
  });
});
