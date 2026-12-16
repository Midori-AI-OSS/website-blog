import { type NextRequest, NextResponse } from 'next/server';
import {
  isValidTtsPlaybackIdentity,
  ttsPlaybackIdentityQuery,
} from '@/lib/tts/contract';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TTS_BASE = 'http://127.0.0.1:8888';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ type: string; slug: string }> },
) {
  try {
    const { type, slug } = await params;
    const contentHash = request.nextUrl.searchParams.get('content_hash');
    const cacheVersion = request.nextUrl.searchParams.get('cache_version');
    const packageHash = request.nextUrl.searchParams.get('package_hash');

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

    const upstreamHeaders = new Headers();
    const range = request.headers.get('range');
    if (range) {
      upstreamHeaders.set('Range', range);
    }

    const upstream = await fetch(
      `${TTS_BASE}/audio/${encodeURIComponent(type)}/${encodeURIComponent(slug)}?${ttsPlaybackIdentityQuery(contentHash ?? '', packageHash ?? '')}`,
      {
        cache: 'no-store',
        headers: upstreamHeaders,
      },
    );

    if (upstream.status === 404) {
      return NextResponse.json(
        { error: 'Audio not found' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    if (upstream.status === 416) {
      const headers = new Headers(upstream.headers);
      headers.set('Cache-Control', 'no-store');
      return new NextResponse(upstream.body, {
        status: upstream.status,
        headers,
      });
    }

    if (!upstream.ok) {
      return NextResponse.json(
        { error: 'Upstream error' },
        { status: upstream.status, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set('Cache-Control', 'public, max-age=31536000, immutable');

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown upstream error';
    return NextResponse.json(
      { error: 'TTS service unavailable', detail: message },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

