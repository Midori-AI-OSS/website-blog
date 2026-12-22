import { afterEach, describe, expect, test } from 'bun:test';
import {
  RADIO_HEALTH_UPSTREAM_TIMEOUT_MS,
  resetRadioHealthManagerForTests,
} from '@/lib/radio/radioHealthManager';
import { createFetchMock } from '@/lib/test-utils/mockFetch';
import { GET } from './route';

const originalFetch = globalThis.fetch;

const radioRuntime = {
  status: 'ready',
  warmup_active: false,
  track_count: 12,
  cached_tracks: 8,
  cached_bytes: 2_048,
};

function upstreamHealthResponse(): Response {
  return new Response(
    JSON.stringify({
      version: 'radio.health.v1',
      ok: true,
      now: '2026-08-31T00:00:00.000Z',
      data: { name: 'radio', status: 'healthy', data: radioRuntime },
      error: null,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetRadioHealthManagerForTests();
});

describe('/api/radio/health', () => {
  test('shares one startup health probe across concurrent requests', async () => {
    let upstreamFetches = 0;
    globalThis.fetch = ((input) => {
      expect(String(input)).toBe('https://radio.midori-ai.xyz/radio/health');
      upstreamFetches += 1;
      return Promise.resolve(upstreamHealthResponse());
    }) as typeof fetch;

    const [first, second] = await Promise.all([GET(), GET()]);

    expect(upstreamFetches).toBe(1);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
  });

  test('allows an upstream health response that arrives after the old three-second budget', async () => {
    globalThis.fetch = ((_input, init) =>
      new Promise<Response>((resolve, reject) => {
        const responseTimer = setTimeout(() => resolve(upstreamHealthResponse()), 4_000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(responseTimer);
          reject(new DOMException('aborted', 'AbortError'));
        });
      })) as typeof fetch;

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 'radio.v1', ok: true });
  });

  test('uses a five-and-a-half-second upstream health budget', () => {
    expect(RADIO_HEALTH_UPSTREAM_TIMEOUT_MS).toBe(5_500);
  });

  test('returns the cached validated upstream success envelope without probing again', async () => {
    let upstreamFetches = 0;
    globalThis.fetch = createFetchMock(() => {
      upstreamFetches += 1;
      return Promise.resolve(upstreamHealthResponse());
    });

    const response = await GET();
    const secondResponse = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 'radio.v1', ok: true });
    expect(secondResponse.status).toBe(200);
    expect(upstreamFetches).toBe(1);
    expect(response.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');
  });

  test('returns a radio.v1 502 envelope for malformed upstream data', async () => {
    globalThis.fetch = createFetchMock(() =>
      Promise.resolve(
        new Response(JSON.stringify({ version: 'wrong', ok: true, data: {} }), { status: 200 }),
      ),
    );

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body).toMatchObject({
      version: 'radio.v1',
      ok: false,
      data: null,
      error: { code: 'UPSTREAM_UNHEALTHY' },
    });
  });

  test('returns a radio.v1 502 envelope when upstream fetch fails', async () => {
    globalThis.fetch = createFetchMock(() => Promise.reject(new Error('radio offline')));

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body).toMatchObject({
      version: 'radio.v1',
      ok: false,
      data: null,
      error: { code: 'UPSTREAM_UNREACHABLE', message: 'radio offline' },
    });
  });

  test('returns a JSON fallback envelope if the health manager throws unexpectedly', async () => {
    const originalSetInterval = globalThis.setInterval;
    globalThis.setInterval = (() => {
      throw new Error('timer unavailable');
    }) as typeof setInterval;

    try {
      const response = await GET();

      expect(response.status).toBe(502);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(response.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');
      expect(await response.json()).toMatchObject({
        version: 'radio.v1',
        ok: false,
        data: null,
        error: { code: 'RADIO_HEALTH_UNAVAILABLE' },
      });
    } finally {
      globalThis.setInterval = originalSetInterval;
    }
  });
});
