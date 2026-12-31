import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import sharp from 'sharp';
import { type ArchivePeriod, getPeriodImageCandidates } from '@/lib/blog/archive';
import type { ImageDimensions, ParsedPost } from '@/lib/blog/parser';
import type { LoreGameGroup } from '@/lib/lore/loader';
import type { SpeciesCareCardEmbedMap } from '@/lib/species-care/types';
import { POST_COVER_PLACEHOLDER_IMAGE, toPostImageApiUrl, transformPostImageUrl } from './imageUrl';

const FINGERPRINT_CACHE_MAX_ENTRIES = 2048;
const imageFingerprintCache = new Map<string, CachedFingerprint>();
const imageDimensionsCache = new Map<string, Promise<ImageDimensions | undefined>>();

interface CachedFingerprint {
  fingerprint: string;
  device: number;
  inode: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

interface StaticImagePath {
  filepath: string;
}

function getFileMetadataSignature(metadata: {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}): Omit<CachedFingerprint, 'fingerprint'> {
  return {
    device: Number(metadata.dev),
    inode: Number(metadata.ino),
    size: Number(metadata.size),
    mtimeMs: metadata.mtimeMs,
    ctimeMs: metadata.ctimeMs,
  };
}

function metadataMatches(
  cached: CachedFingerprint,
  current: Omit<CachedFingerprint, 'fingerprint'>,
) {
  return (
    cached.device === current.device &&
    cached.inode === current.inode &&
    cached.size === current.size &&
    cached.mtimeMs === current.mtimeMs &&
    cached.ctimeMs === current.ctimeMs
  );
}

function rememberFingerprint(
  filepath: string,
  fingerprint: string,
  signature: Omit<CachedFingerprint, 'fingerprint'>,
) {
  imageFingerprintCache.delete(filepath);
  imageFingerprintCache.set(filepath, { fingerprint, ...signature });
  while (imageFingerprintCache.size > FINGERPRINT_CACHE_MAX_ENTRIES) {
    const oldestPath = imageFingerprintCache.keys().next().value as string | undefined;
    if (!oldestPath) break;
    imageFingerprintCache.delete(oldestPath);
  }
}

export async function getFileFingerprint(filepath: string): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const file = await open(filepath, 'r');
    try {
      const beforeSignature = getFileMetadataSignature(await file.stat());
      const cached = imageFingerprintCache.get(filepath);
      if (cached && metadataMatches(cached, beforeSignature)) {
        imageFingerprintCache.delete(filepath);
        imageFingerprintCache.set(filepath, cached);
        return cached.fingerprint;
      }

      const data = await file.readFile();
      const afterSignature = getFileMetadataSignature(await file.stat());
      if (!metadataMatches({ fingerprint: '', ...beforeSignature }, afterSignature)) continue;

      const fingerprint = createHash('sha256').update(data).digest('hex');
      rememberFingerprint(filepath, fingerprint, afterSignature);
      return fingerprint;
    } finally {
      await file.close();
    }
  }

  throw new Error(`Image changed while fingerprinting: ${filepath}`);
}

function getStaticImagePath(
  rawUrl: string,
  includeShared: boolean = false,
): StaticImagePath | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, 'http://local.invalid');
  } catch {
    return null;
  }
  if (parsed.origin !== 'http://local.invalid') return null;

  let area: 'blog' | 'lore' | 'shared';
  let rawRelativePath: string;
  if (parsed.pathname.startsWith('/blog/')) {
    area = 'blog';
    rawRelativePath = parsed.pathname.slice('/blog/'.length);
  } else if (parsed.pathname.startsWith('/lore/')) {
    area = 'lore';
    rawRelativePath = parsed.pathname.slice('/lore/'.length);
  } else if (includeShared && parsed.pathname.startsWith('/shared/')) {
    area = 'shared';
    rawRelativePath = parsed.pathname.slice('/shared/'.length);
  } else {
    return null;
  }

  const segments: string[] = [];
  for (const rawSegment of rawRelativePath.split('/')) {
    if (!rawSegment) continue;
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    if (
      segment === '.' ||
      segment === '..' ||
      segment.includes('/') ||
      segment.includes('\\') ||
      segment.includes('\0')
    ) {
      return null;
    }
    segments.push(segment);
  }

  if (segments.length === 0) return null;

  const root = resolve(process.cwd(), 'public', area);
  const filepath = resolve(root, ...segments);
  const relativePath = relative(root, filepath);
  if (relativePath === '' || relativePath.startsWith(`..${sep}`) || relativePath === '..')
    return null;

  return { filepath };
}

function withFingerprint(rawUrl: string, fingerprint: string): string {
  const parsed = new URL(rawUrl, 'http://local.invalid');
  parsed.searchParams.delete('v');
  parsed.searchParams.set('v', fingerprint);
  const query = parsed.searchParams.toString();
  return `${parsed.pathname}${query ? `?${query}` : ''}${parsed.hash}`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fingerprintSource(rawUrl: string, includeShared: boolean): Promise<string> {
  const staticPath = getStaticImagePath(rawUrl, includeShared);
  if (!staticPath) return rawUrl;

  try {
    const fingerprint = await getFileFingerprint(staticPath.filepath);
    return withFingerprint(rawUrl, fingerprint);
  } catch (error) {
    throw new Error(`Unable to fingerprint local image ${rawUrl}: ${getErrorMessage(error)}`, {
      cause: error,
    });
  }
}

/** Add or refresh a file-content fingerprint on a local Blog or Lore source URL. */
export async function fingerprintImageSource(rawUrl: string): Promise<string> {
  return fingerprintSource(rawUrl, false);
}

/** Add or refresh a file-content fingerprint on a local Blog, Lore, or Shared token URL. */
export async function fingerprintPostImageTokenSource(rawUrl: string): Promise<string> {
  return fingerprintSource(rawUrl, true);
}

interface FingerprintedImageSource {
  source: string;
  usedFallback: boolean;
}

async function fingerprintImageSourceWithFallbackResult(
  rawUrl: string,
  fallbackSource: string,
  context: string,
  includeShared = false,
): Promise<FingerprintedImageSource> {
  const fingerprint = includeShared ? fingerprintPostImageTokenSource : fingerprintImageSource;
  try {
    return { source: await fingerprint(rawUrl), usedFallback: false };
  } catch (error) {
    console.error(
      `Unable to fingerprint ${context} ${rawUrl}; using ${fallbackSource}:`,
      getErrorMessage(error),
    );
    if (rawUrl === fallbackSource) throw error;

    try {
      return { source: await fingerprint(fallbackSource), usedFallback: true };
    } catch (fallbackError) {
      console.error(
        `Unable to fingerprint the ${context} fallback ${fallbackSource}:`,
        getErrorMessage(fallbackError),
      );
      throw fallbackError;
    }
  }
}

export async function fingerprintImageSourceWithFallback(
  rawUrl: string,
  fallbackSource: string,
  context: string,
  includeShared = false,
): Promise<string> {
  return (
    await fingerprintImageSourceWithFallbackResult(rawUrl, fallbackSource, context, includeShared)
  ).source;
}

export async function tryFingerprintImageSource(
  rawUrl: string,
  context: string,
): Promise<string | undefined> {
  try {
    return await fingerprintImageSource(rawUrl);
  } catch (error) {
    console.error(
      `Unable to fingerprint ${context} ${rawUrl}; omitting the image:`,
      getErrorMessage(error),
    );
    return undefined;
  }
}

export async function getFingerprintedPlaceholderImageUrl(): Promise<string> {
  try {
    return transformPostImageUrl(await fingerprintImageSource(POST_COVER_PLACEHOLDER_IMAGE));
  } catch (error) {
    console.error(
      `Unable to fingerprint required image placeholder ${POST_COVER_PLACEHOLDER_IMAGE}:`,
      getErrorMessage(error),
    );
    throw error;
  }
}

function readImageDimensions(
  filepath: string,
  fingerprint: string,
): Promise<ImageDimensions | undefined> {
  const existing = imageDimensionsCache.get(fingerprint);
  if (existing) return existing;

  const promise = sharp(filepath)
    .metadata()
    .then((metadata): ImageDimensions | undefined => {
      if (!metadata.width || !metadata.height) return undefined;
      const rotated = (metadata.orientation ?? 1) >= 5;
      return {
        width: rotated ? metadata.height : metadata.width,
        height: rotated ? metadata.width : metadata.height,
      };
    })
    .catch(() => undefined);

  imageDimensionsCache.set(fingerprint, promise);
  if (imageDimensionsCache.size > FINGERPRINT_CACHE_MAX_ENTRIES) {
    const oldest = imageDimensionsCache.keys().next().value;
    if (oldest !== undefined) imageDimensionsCache.delete(oldest);
  }
  return promise;
}

async function getDimensionsForFingerprintedUrl(
  fingerprintedUrl: string,
  includeShared = false,
): Promise<ImageDimensions | undefined> {
  const staticPath = getStaticImagePath(fingerprintedUrl, includeShared);
  if (!staticPath) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(fingerprintedUrl, 'http://local.invalid');
  } catch {
    return undefined;
  }
  const version = parsed.searchParams.get('v')?.toLowerCase();
  if (!version || !/^[a-f\d]{64}$/.test(version)) return undefined;

  return readImageDimensions(staticPath.filepath, version);
}

function recordImageDimensions(
  map: Record<string, ImageDimensions>,
  fingerprintedUrl: string,
  dimensions: ImageDimensions | undefined,
): void {
  if (!dimensions) return;
  const apiUrl = toPostImageApiUrl(fingerprintedUrl) ?? transformPostImageUrl(fingerprintedUrl);
  map[apiUrl] = dimensions;
  if (fingerprintedUrl !== apiUrl) {
    map[fingerprintedUrl] = dimensions;
  }
}

async function fingerprintImageTokens(
  markdown: string,
  fallbackSource: string,
  imageDimensions: Record<string, ImageDimensions>,
): Promise<string> {
  const matches = [...markdown.matchAll(/\{\{\s*image\s*:\s*([^}]+?)\s*\}\}/gi)];
  if (matches.length === 0) return markdown;

  const replacements = await Promise.all(
    matches.map(async (match) => {
      const token = match[0];
      const rawPath = match[1]?.trim();
      if (!token || !rawPath) return [token ?? '', token ?? ''] as const;
      const result = await fingerprintImageSourceWithFallbackResult(
        rawPath,
        fallbackSource,
        'post image token',
        true,
      );
      const dims = await getDimensionsForFingerprintedUrl(result.source, true);
      recordImageDimensions(imageDimensions, result.source, dims);
      if (result.usedFallback) {
        const fallbackImageUrl =
          toPostImageApiUrl(result.source) ?? transformPostImageUrl(result.source);
        return [token, `![Image fallback](${fallbackImageUrl})`] as const;
      }
      return [token, token.replace(rawPath, result.source)] as const;
    }),
  );

  let output = markdown;
  for (const [source, replacement] of replacements) {
    if (source && source !== replacement) output = output.replace(source, replacement);
  }
  return output;
}

async function fingerprintMarkdownImageLinks(
  markdown: string,
  fallbackSource: string,
  imageDimensions: Record<string, ImageDimensions>,
): Promise<string> {
  const matches = [...markdown.matchAll(/(!\[[^\]]*\]\()([^\s)]+)((?:\s+"[^"]*")?\))/g)];
  if (matches.length === 0) return markdown;

  const replacements = await Promise.all(
    matches.map(async (match) => {
      const fullMatch = match[0];
      const rawUrl = match[2];
      if (!fullMatch || !rawUrl) return [fullMatch ?? '', fullMatch ?? ''] as const;

      const versionedUrl = await fingerprintImageSourceWithFallback(
        rawUrl,
        fallbackSource,
        'Markdown image',
        true,
      );
      const dims = await getDimensionsForFingerprintedUrl(versionedUrl, true);
      recordImageDimensions(imageDimensions, versionedUrl, dims);
      return [fullMatch, fullMatch.replace(rawUrl, versionedUrl)] as const;
    }),
  );

  let output = markdown;
  for (const [source, replacement] of replacements) {
    if (source && source !== replacement) output = output.replace(source, replacement);
  }
  return output;
}

export interface FingerprintPostImagesOptions {
  placeholderSource?: string;
  imageFallbackSource?: string;
}

export async function fingerprintPostImages(
  post: ParsedPost,
  options: FingerprintPostImagesOptions = {},
): Promise<ParsedPost> {
  const placeholderSource = options.placeholderSource ?? POST_COVER_PLACEHOLDER_IMAGE;
  const sourceCover = post.metadata.cover_image?.trim() || placeholderSource;
  const placeholder = await fingerprintImageSourceWithFallback(
    placeholderSource,
    placeholderSource,
    'required post image placeholder',
  );
  const coverImage = await fingerprintImageSourceWithFallback(
    sourceCover,
    placeholderSource,
    'post cover',
  );
  const tokenFallbackSource = options.imageFallbackSource
    ? await fingerprintImageSourceWithFallback(
        options.imageFallbackSource,
        placeholderSource,
        'post image fallback',
      )
    : coverImage || placeholder;
  const imageDimensions: Record<string, ImageDimensions> = {};
  const [coverDimensions, tokenContent] = await Promise.all([
    getDimensionsForFingerprintedUrl(coverImage, false),
    fingerprintImageTokens(post.content, tokenFallbackSource, imageDimensions),
  ]);
  const versionedContent = await fingerprintMarkdownImageLinks(
    tokenContent,
    tokenFallbackSource,
    imageDimensions,
  );

  return {
    ...post,
    metadata: { ...post.metadata, cover_image: coverImage },
    content: versionedContent,
    rawMarkdown: post.rawMarkdown === post.content ? versionedContent : post.rawMarkdown,
    ...(coverDimensions ? { coverDimensions } : {}),
    ...(Object.keys(imageDimensions).length > 0 ? { imageDimensions } : {}),
  };
}

export async function fingerprintPosts(
  posts: readonly ParsedPost[],
  options: FingerprintPostImagesOptions = {},
): Promise<ParsedPost[]> {
  return Promise.all(posts.map((post) => fingerprintPostImages(post, options)));
}

export async function fingerprintArchivePeriods(
  periods: readonly ArchivePeriod[],
): Promise<ArchivePeriod[]> {
  return Promise.all(
    periods.map(async (period) => {
      const candidates = [
        ...getPeriodImageCandidates(period.newestMonth, period.year),
        POST_COVER_PLACEHOLDER_IMAGE,
      ];
      const artwork = await Promise.all(candidates.map(readArchiveArtwork));
      const available = artwork.filter((image) => image !== null);
      const first = available[0];
      return {
        ...period,
        coverImageUrl: first?.url ?? null,
        coverDimensions: first?.dimensions,
        imageCandidates: available.map((image) => image.url),
      };
    }),
  );
}

async function readArchiveArtwork(source: string) {
  const path = getStaticImagePath(source);
  if (!path) return null;

  try {
    const fingerprint = await getFileFingerprint(path.filepath);
    const dimensions = await readImageDimensions(path.filepath, fingerprint);
    return {
      url: transformPostImageUrl(withFingerprint(source, fingerprint)),
      dimensions,
    };
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
      console.error(`Unable to fingerprint archive artwork ${source}:`, getErrorMessage(error));
    }
    return null;
  }
}

export async function fingerprintLoreGameGroups(
  groups: readonly LoreGameGroup[],
): Promise<LoreGameGroup[]> {
  return Promise.all(
    groups.map(async (group) => {
      const [posts, coverImage] = await Promise.all([
        fingerprintPosts(group.posts, {
          imageFallbackSource: group.game.coverImage ?? POST_COVER_PLACEHOLDER_IMAGE,
        }),
        group.game.coverImage
          ? fingerprintImageSourceWithFallback(
              group.game.coverImage,
              POST_COVER_PLACEHOLDER_IMAGE,
              'Lore game cover',
            )
          : Promise.resolve(undefined),
      ]);
      const coverDimensions = coverImage
        ? await getDimensionsForFingerprintedUrl(coverImage, false)
        : undefined;
      return {
        ...group,
        game: {
          ...group.game,
          coverImage,
          ...(coverDimensions ? { coverDimensions } : {}),
        },
        posts,
      };
    }),
  );
}

export async function fingerprintSpeciesCareCards(
  cards: SpeciesCareCardEmbedMap,
): Promise<SpeciesCareCardEmbedMap> {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(cards).map(async ([key, card]) => {
        const slug = card.record?.slug;
        if (card.status !== 'loaded' || !slug) return [key, card] as const;

        const [photoSource, backgroundPhotoSource] = await Promise.all([
          tryFingerprintImageSource(`/lore/species-photos/${slug}.png`, 'species photo'),
          tryFingerprintImageSource(
            `/lore/species-photos/backgrounds/${slug}-signing.png`,
            'species signing photo',
          ),
        ]);
        return [
          key,
          {
            ...card,
            photoUrl: photoSource ? transformPostImageUrl(photoSource) : undefined,
            backgroundPhotoUrl: backgroundPhotoSource
              ? transformPostImageUrl(backgroundPhotoSource)
              : undefined,
          },
        ] as const;
      }),
    ),
  );
}

export function clearImageFingerprintCacheForTests(): void {
  imageFingerprintCache.clear();
  imageDimensionsCache.clear();
}
