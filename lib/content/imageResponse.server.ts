import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NextResponse } from 'next/server';
import { imageByteCache } from './imageByteCache.server';
import { getFileFingerprint } from './imageFingerprint.server';
import {
  beginImageRequest,
  endImageRequest,
  getOrCreateImageVariant,
  IMAGE_VARIANT_SPECS,
  parseImageVariantTier,
} from './imageVariants.server';

const IMMUTABLE_IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

interface ImageResponseOptions {
  filepath: string;
  cachePath: string;
  contentType: string;
  requestedVersions: string[];
  requestedTiers?: string[];
}

function invalidFingerprintResponse(): NextResponse {
  return new NextResponse('A valid SHA-256 image fingerprint is required', {
    status: 400,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function invalidTierResponse(): NextResponse {
  return new NextResponse('Invalid image tier; expected tiny, sm, or md', {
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
  requestedTiers = [],
}: ImageResponseOptions): Promise<NextResponse> {
  const { tier, valid: tierValid } = parseImageVariantTier(requestedTiers);
  if (!tierValid) {
    return invalidTierResponse();
  }

  if (requestedVersions.length !== 1 || !/^[a-f\d]{64}$/i.test(requestedVersions[0] ?? '')) {
    return invalidFingerprintResponse();
  }

  const requestedVersion = requestedVersions[0]?.toLowerCase();
  if (!requestedVersion) return invalidFingerprintResponse();

  const cacheControl = tier
    ? IMAGE_VARIANT_SPECS[tier].cacheControl
    : IMMUTABLE_IMAGE_CACHE_CONTROL;

  beginImageRequest();
  try {
    const fingerprintFromMetadata = await getFileFingerprint(filepath);
    if (requestedVersion !== fingerprintFromMetadata) {
      return versionMismatchResponse();
    }

    const cacheKey = tier
      ? `${cachePath}:${fingerprintFromMetadata}:${tier}`
      : `${cachePath}:${fingerprintFromMetadata}`;
    const cached = imageByteCache.get(cacheKey);
    if (cached) {
      return new NextResponse(new Uint8Array(cached.data), {
        headers: {
          'Content-Type': cached.contentType,
          'Cache-Control': cacheControl,
        },
      });
    }

    const data = await readFile(filepath);
    const fingerprintFromData = createHash('sha256').update(data).digest('hex');
    if (requestedVersion !== fingerprintFromData) return versionMismatchResponse();

    if (!tier) {
      const finalCacheKey = `${cachePath}:${fingerprintFromData}`;
      imageByteCache.set(finalCacheKey, { data, contentType });

      return new NextResponse(new Uint8Array(data), {
        headers: {
          'Content-Type': contentType,
          'Cache-Control': IMMUTABLE_IMAGE_CACHE_CONTROL,
        },
      });
    }

    const variant = await getOrCreateImageVariant({
      filepath,
      fingerprint: fingerprintFromData,
      tier,
      originalData: data,
      originalContentType: contentType,
    });
    const finalCacheKey = `${cachePath}:${fingerprintFromData}:${tier}`;
    imageByteCache.set(finalCacheKey, { data: variant.data, contentType: variant.contentType });

    return new NextResponse(new Uint8Array(variant.data), {
      headers: {
        'Content-Type': variant.contentType,
        'Cache-Control': cacheControl,
      },
    });
  } finally {
    endImageRequest();
  }
}
