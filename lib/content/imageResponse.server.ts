import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NextResponse } from 'next/server';
import { imageByteCache } from './imageByteCache.server';
import { getFileFingerprint } from './imageFingerprint.server';

const IMMUTABLE_IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

interface ImageResponseOptions {
  filepath: string;
  cachePath: string;
  contentType: string;
  requestedVersions: string[];
}

function invalidFingerprintResponse(): NextResponse {
  return new NextResponse('A valid SHA-256 image fingerprint is required', {
    status: 400,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function versionMismatchResponse(): NextResponse {
  return new NextResponse('Image version mismatch', {
    status: 409,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function serveFingerprintedImage({
  filepath,
  cachePath,
  contentType,
  requestedVersions,
}: ImageResponseOptions): Promise<NextResponse> {
  if (requestedVersions.length !== 1 || !/^[a-f\d]{64}$/i.test(requestedVersions[0] ?? '')) {
    return invalidFingerprintResponse();
  }

  const requestedVersion = requestedVersions[0]?.toLowerCase();
  if (!requestedVersion) return invalidFingerprintResponse();

  const fingerprintFromMetadata = await getFileFingerprint(filepath);
  if (requestedVersion !== fingerprintFromMetadata) {
    return versionMismatchResponse();
  }

  const cacheKey = `${cachePath}:${fingerprintFromMetadata}`;
  const cached = imageByteCache.get(cacheKey);
  if (cached) {
    return new NextResponse(new Uint8Array(cached.data), {
      headers: {
        'Content-Type': cached.contentType,
        'Cache-Control': IMMUTABLE_IMAGE_CACHE_CONTROL,
      },
    });
  }

  const data = await readFile(filepath);
  const fingerprintFromData = createHash('sha256').update(data).digest('hex');
  if (requestedVersion !== fingerprintFromData) return versionMismatchResponse();

  const finalCacheKey = `${cachePath}:${fingerprintFromData}`;
  imageByteCache.set(finalCacheKey, { data, contentType });

  return new NextResponse(new Uint8Array(data), {
    headers: {
      'Content-Type': contentType,
      'Cache-Control': IMMUTABLE_IMAGE_CACHE_CONTROL,
    },
  });
}
