export const TTS_CACHE_VERSION = '1-7';
/**
 * All TTS document and manifest offsets use JavaScript UTF-16 code units: the
 * same unit used by String#length, String#slice, and DOM Text/Range offsets.
 */
export const TTS_OFFSET_UNIT = 'utf16_code_units' as const;
export type TtsOffsetUnit = typeof TTS_OFFSET_UNIT;
export const TTS_CONTENT_HASH_PATTERN = /^[a-f0-9]{64}$/;

export type TtsState = 'not_generated' | 'generating' | 'ready';
export type TtsAudioSource = 'generated' | 'prerecorded';

export interface TtsTimedStatement {
  start: number;
  end: number;
  paragraph: number;
  chunk: number;
  start_ms: number;
  end_ms: number;
  language?: 'celestial' | 'abyssal';
  understood?: boolean;
}

export interface TtsManifestChunk {
  index: number;
  start: number;
  end: number;
  generated: boolean;
  start_ms?: number;
  end_ms?: number;
}

export interface TtsManifest {
  cache_version: string;
  content_hash: string;
  package_hash?: string;
  source?: TtsAudioSource;
  audio_file?: 'audio.wav' | 'audio.flac';
  audio_media_type?: 'audio/wav' | 'audio/flac';
  offset_unit: TtsOffsetUnit;
  text_length: number;
  paragraph_gap_ms: number;
  duration_ms: number;
  chunks: TtsManifestChunk[];
  statements: TtsTimedStatement[];
  non_speech_intervals?: TtsNonSpeechInterval[];
}

export interface TtsNonSpeechInterval {
  start_ms: number;
  end_ms: number;
  kind: 'pause' | 'music' | 'ambience' | 'sound_effect';
}

export interface TtsStatusPayload {
  status: TtsState;
  generated_chunks: number;
  total_chunks: number;
  playable: boolean;
  cache_version: string;
  content_hash: string;
  package_hash?: string;
  audio_source?: TtsAudioSource;
  manifest?: TtsManifest;
}

export interface TtsHighlightRange {
  start: number;
  end: number;
  precision: 'statement' | 'chunk';
  /** Duration used for the visual handoff into and out of this range. */
  handoff_ms: number;
}

export function isValidTtsIdentity(contentHash: string | null, cacheVersion: string | null) {
  return cacheVersion === TTS_CACHE_VERSION && TTS_CONTENT_HASH_PATTERN.test(contentHash ?? '');
}

export function isValidTtsPlaybackIdentity(
  contentHash: string | null,
  cacheVersion: string | null,
  packageHash: string | null,
) {
  return (
    isValidTtsIdentity(contentHash, cacheVersion) &&
    TTS_CONTENT_HASH_PATTERN.test(packageHash ?? '')
  );
}

export function ttsIdentityQuery(contentHash: string): string {
  const params = new URLSearchParams({
    content_hash: contentHash,
    cache_version: TTS_CACHE_VERSION,
  });
  return params.toString();
}

export function ttsPlaybackIdentityQuery(contentHash: string, packageHash: string): string {
  const params = new URLSearchParams({
    content_hash: contentHash,
    cache_version: TTS_CACHE_VERSION,
    package_hash: packageHash,
  });
  return params.toString();
}

