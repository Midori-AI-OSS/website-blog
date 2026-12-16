import { NextResponse } from 'next/server';
import {
  isValidTtsPlaybackIdentity,
  ttsPlaybackIdentityQuery,
} from '@/lib/tts/contract';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TTS_BASE = 'http://127.0.0.1:8888';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ type: string; slug: string }> },
) {
  try {
    const { type, slug } = await params;
    const requestUrl = new URL(request.url);
    const contentHash = requestUrl.searchParams.get('content_hash');
    const cacheVersion = requestUrl.searchParams.get('cache_version');
    const packageHash = requestUrl.searchParams.get('package_hash');

    if (!['blog', 'lore'].includes(type)) {
      return NextResponse.json(
        { error: 'Invalid type' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (!isValidTtsPlaybackIdentity(contentHash, cacheVersion, packageHash)) {
      return NextResponse.json(
        { error: 'Invalid TTS content or playback package fingerprint' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const upstream = await fetch(
      `${TTS_BASE}/manifest/${encodeURIComponent(type)}/${encodeURIComponent(slug)}?${ttsPlaybackIdentityQuery(contentHash ?? '', packageHash ?? '')}`,
      { cache: 'no-store' },
    );
    const body = await upstream.text();
    if (!upstream.ok) {
      return new NextResponse(body, {
        status: upstream.status,
        headers: {
          'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
          'Cache-Control': 'no-store',
        },
      });
    }

    const headers = new Headers(upstream.headers);
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    return new NextResponse(body, { status: upstream.status, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown upstream error';
    return NextResponse.json(
      { error: 'TTS service unavailable', detail: message },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
