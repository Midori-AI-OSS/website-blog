import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { GET as getBlogImage } from '../../app/api/blog-images/[...path]/route';
import { imageByteCache } from './imageByteCache.server';
import {
  beginImageRequest,
  endImageRequest,
  getImageVariantDiskPath,
  getOrCreateImageVariant,
  hasActiveImageRequests,
  hasImageVariantOnDisk,
  parseImageVariantTier,
  pruneImageVariantCache,
  resetImageVariantStateForTests,
} from './imageVariants.server';

let cacheDir = '';

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'website-blog-variants-test-'));
  imageByteCache.clear();
  resetImageVariantStateForTests();
});

afterEach(async () => {
  resetImageVariantStateForTests();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
});

describe('imageVariants.server', () => {
  test('parses valid and invalid tier query values', () => {
    expect(parseImageVariantTier([])).toEqual({ tier: null, valid: true });
    expect(parseImageVariantTier(['tiny'])).toEqual({ tier: 'tiny', valid: true });
    expect(parseImageVariantTier(['sm'])).toEqual({ tier: 'sm', valid: true });
    expect(parseImageVariantTier(['md'])).toEqual({ tier: 'md', valid: true });
    expect(parseImageVariantTier(['xl'])).toEqual({ tier: null, valid: false });
    expect(parseImageVariantTier(['tiny', 'sm'])).toEqual({ tier: null, valid: false });
  });

  test('tracks active image requests for idle prewarmer yielding', () => {
    expect(hasActiveImageRequests()).toBe(false);
    beginImageRequest();
    expect(hasActiveImageRequests()).toBe(true);
    beginImageRequest();
    endImageRequest();
    expect(hasActiveImageRequests()).toBe(true);
    endImageRequest();
    expect(hasActiveImageRequests()).toBe(false);
    endImageRequest();
    expect(hasActiveImageRequests()).toBe(false);
  });

  test('generates and caches private tiny, sm, and md WebP variants atomically in cacheDir', async () => {
    const filepath = join(process.cwd(), 'public/shared/2026-12-16/wrapped-gift.png');
    const sourceBytes = await readFile(filepath);
    const fingerprint = createHash('sha256').update(sourceBytes).digest('hex');

    const tiny = await getOrCreateImageVariant({
      filepath,
      fingerprint,
      tier: 'tiny',
      originalData: sourceBytes,
      originalContentType: 'image/png',
      cacheDir,
    });
    const sm = await getOrCreateImageVariant({
      filepath,
      fingerprint,
      tier: 'sm',
      originalData: sourceBytes,
      originalContentType: 'image/png',
      cacheDir,
    });
    const md = await getOrCreateImageVariant({
      filepath,
      fingerprint,
      tier: 'md',
      originalData: sourceBytes,
      originalContentType: 'image/png',
      cacheDir,
    });

    expect(tiny.contentType).toBe('image/webp');
    expect(sm.contentType).toBe('image/webp');
    expect(md.contentType).toBe('image/webp');

    const tinyMeta = await sharp(tiny.data).metadata();
    const smMeta = await sharp(sm.data).metadata();
    const mdMeta = await sharp(md.data).metadata();

    expect(Math.max(tinyMeta.width ?? 0, tinyMeta.height ?? 0)).toBeLessThanOrEqual(64);
    expect(Math.max(smMeta.width ?? 0, smMeta.height ?? 0)).toBeLessThanOrEqual(480);
    expect(Math.max(mdMeta.width ?? 0, mdMeta.height ?? 0)).toBeLessThanOrEqual(1080);

    expect(await hasImageVariantOnDisk(fingerprint, 'tiny', cacheDir)).toBe(true);
    expect(await hasImageVariantOnDisk(fingerprint, 'sm', cacheDir)).toBe(true);
    expect(await hasImageVariantOnDisk(fingerprint, 'md', cacheDir)).toBe(true);

    const diskPath = getImageVariantDiskPath(fingerprint, 'tiny', cacheDir);
    const diskBytes = await readFile(diskPath);
    expect(diskBytes.equals(tiny.data)).toBe(true);
    expect((await stat(diskPath)).mode & 0o777).toBe(0o600);

    // Prune budget smaller than total size removes oldest entries cleanly
    const totalSize =
      (await stat(getImageVariantDiskPath(fingerprint, 'tiny', cacheDir))).size +
      (await stat(getImageVariantDiskPath(fingerprint, 'sm', cacheDir))).size +
      (await stat(getImageVariantDiskPath(fingerprint, 'md', cacheDir))).size;
    const removed = await pruneImageVariantCache(cacheDir, Math.max(1, totalSize - 10));
    expect(removed).toBeGreaterThanOrEqual(1);
  });

  test('serves immutable cache header for full, tiny, and sm, no-store for md, and 400 for invalid tier', async () => {
    const filepath = join(process.cwd(), 'public/blog/2026-05-07.png');
    const sourceBytes = await readFile(filepath);
    const fingerprint = createHash('sha256').update(sourceBytes).digest('hex');
    const params = { params: Promise.resolve({ path: ['2026-05-07.png'] }) };

    const full = await getBlogImage(
      new NextRequest(`http://localhost/api/blog-images/2026-05-07.png?v=${fingerprint}`),
      params,
    );
    const tiny = await getBlogImage(
      new NextRequest(`http://localhost/api/blog-images/2026-05-07.png?v=${fingerprint}&tier=tiny`),
      params,
    );
    const sm = await getBlogImage(
      new NextRequest(`http://localhost/api/blog-images/2026-05-07.png?v=${fingerprint}&tier=sm`),
      params,
    );
    const md = await getBlogImage(
      new NextRequest(`http://localhost/api/blog-images/2026-05-07.png?v=${fingerprint}&tier=md`),
      params,
    );
    const bad = await getBlogImage(
      new NextRequest(`http://localhost/api/blog-images/2026-05-07.png?v=${fingerprint}&tier=huge`),
      params,
    );

    expect(full.status).toBe(200);
    expect(full.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(full.headers.get('Content-Type')).toBe('image/png');

    expect(tiny.status).toBe(200);
    expect(tiny.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(tiny.headers.get('Content-Type')).toBe('image/webp');

    expect(sm.status).toBe(200);
    expect(sm.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(sm.headers.get('Content-Type')).toBe('image/webp');

    expect(md.status).toBe(200);
    expect(md.headers.get('Cache-Control')).toBe('no-store');
    expect(md.headers.get('Content-Type')).toBe('image/webp');

    expect(bad.status).toBe(400);
    expect(bad.headers.get('Cache-Control')).toBe('no-store');
    expect(hasActiveImageRequests()).toBe(false);
  });
});
