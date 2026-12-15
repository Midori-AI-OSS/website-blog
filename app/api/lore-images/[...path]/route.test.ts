import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { NextRequest } from 'next/server';
import { imageByteCache } from '@/lib/content/imageByteCache.server';
import { GET as getLoreImage } from './route';

let fixtureDirectory = '';
let fixtureName = '';
let imageBytes = Buffer.from('lore image test bytes');

beforeEach(async () => {
  fixtureDirectory = await mkdtemp(join(process.cwd(), 'public/lore/test-fingerprint-'));
  fixtureName = basename(fixtureDirectory);
  imageBytes = Buffer.from('lore image test bytes');
  await writeFile(join(fixtureDirectory, 'sample.webp'), imageBytes);
  imageByteCache.clear();
});

afterEach(async () => {
  if (fixtureDirectory) await rm(fixtureDirectory, { recursive: true, force: true });
});

function makeRequest(path: string[], search = ''): NextRequest {
  return new NextRequest(`http://localhost/api/lore-images/${path.join('/')}${search}`);
}

function makeParams(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

describe('Lore image route', () => {
  test('serves matching image bytes with the immutable one-year policy', async () => {
    const path = [fixtureName, 'sample.webp'];
    const fingerprint = createHash('sha256').update(imageBytes).digest('hex');
    const response = await getLoreImage(makeRequest(path, `?v=${fingerprint}`), makeParams(path));

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(imageBytes);
  });

  test('rejects missing and malformed fingerprints with no-store', async () => {
    const path = [fixtureName, 'sample.webp'];
    const responses = await Promise.all([
      getLoreImage(makeRequest(path), makeParams(path)),
      getLoreImage(makeRequest(path, '?v='), makeParams(path)),
      getLoreImage(makeRequest(path, '?v=not-a-sha256'), makeParams(path)),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(400);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  test('rejects stale fingerprints and returns 404 for a missing file', async () => {
    const path = [fixtureName, 'sample.webp'];
    const stale = await getLoreImage(makeRequest(path, `?v=${'0'.repeat(64)}`), makeParams(path));
    const missingPath = [fixtureName, 'missing.png'];
    const missing = await getLoreImage(
      makeRequest(missingPath, `?v=${'a'.repeat(64)}`),
      makeParams(missingPath),
    );

    expect(stale.status).toBe(409);
    expect(stale.headers.get('Cache-Control')).toBe('no-store');
    expect(missing.status).toBe(404);
  });
});
