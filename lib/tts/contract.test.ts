import { describe, expect, test } from 'bun:test';
import {
  TTS_CACHE_VERSION,
  isValidTtsIdentity,
  isValidTtsPlaybackIdentity,
  ttsPlaybackIdentityQuery,
} from './contract';

const contentHash = 'a'.repeat(64);
const packageHash = 'b'.repeat(64);

describe('TTS playback identity', () => {
  test('requires both document and finalized package fingerprints', () => {
    expect(isValidTtsIdentity(contentHash, TTS_CACHE_VERSION)).toBe(true);
    expect(isValidTtsPlaybackIdentity(contentHash, TTS_CACHE_VERSION, packageHash)).toBe(true);
    expect(isValidTtsPlaybackIdentity(contentHash, TTS_CACHE_VERSION, null)).toBe(false);
    expect(isValidTtsPlaybackIdentity(contentHash, 'old-version', packageHash)).toBe(false);
  });

  test('uses all cache identity fields for immutable playback URLs', () => {
    const query = new URLSearchParams(ttsPlaybackIdentityQuery(contentHash, packageHash));

    expect(query.get('content_hash')).toBe(contentHash);
    expect(query.get('cache_version')).toBe(TTS_CACHE_VERSION);
    expect(query.get('package_hash')).toBe(packageHash);
  });
});
