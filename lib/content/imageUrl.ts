/**
 * Shared image URL transforms for blog/lore content.
 */

export const POST_COVER_PLACEHOLDER_IMAGE = '/blog/placeholder.png';

type TokenImageArea = 'lore' | 'shared';

export type ImageVariantTier = 'tiny' | 'sm' | 'md';

const IMAGE_API_PREFIXES = ['/api/blog-images/', '/api/lore-images/', '/api/shared-images/'];

function hasValidFingerprint(parsed: URL): boolean {
  const versions = parsed.searchParams.getAll('v');
  return versions.length === 1 && /^[a-f\d]{64}$/i.test(versions[0] ?? '');
}

export function withImageTier(url: string, tier: ImageVariantTier): string {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return url;

  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'http://local.invalid');
  } catch {
    return url;
  }
  if (parsed.origin !== 'http://local.invalid') return url;
  if (!IMAGE_API_PREFIXES.some((prefix) => parsed.pathname.startsWith(prefix))) return url;
  if (!hasValidFingerprint(parsed)) return url;

  parsed.searchParams.set('tier', tier);
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function getTokenImageApiUrl(rawPath: string, area: TokenImageArea): string | null {
  const raw = rawPath.trim();
  if (!raw) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw, 'http://local.invalid');
  } catch {
    return null;
  }
  if (parsed.origin !== 'http://local.invalid') return null;
  if (!hasValidFingerprint(parsed)) return null;

  const prefix = `/${area}/`;
  if (!parsed.pathname.toLowerCase().startsWith(prefix)) return null;

  const normalized = parsed.pathname
    .slice(prefix.length)
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .trim();
  if (!normalized) return null;

  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0 || (area === 'shared' && segments.length < 2)) return null;

  let encoded: string;
  try {
    encoded = segments.map((segment) => encodeURIComponent(decodeURIComponent(segment))).join('/');
  } catch {
    return null;
  }
  return `/api/${area}-images/${encoded}${parsed.search}${parsed.hash}`;
}

export function transformPostImageUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url, 'http://local.invalid');
  } catch {
    return url;
  }
  if (parsed.origin !== 'http://local.invalid') return url;

  if (parsed.pathname.startsWith('/blog/')) {
    if (!hasValidFingerprint(parsed)) return url;
    return `/api/blog-images/${parsed.pathname.slice('/blog/'.length)}${parsed.search}${parsed.hash}`;
  }

  if (parsed.pathname.startsWith('/lore/')) {
    return getTokenImageApiUrl(url, 'lore') ?? url;
  }

  return url;
}

export function resolvePostCoverImageUrl(
  url: string | null | undefined,
  placeholderUrl: string,
): string {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return placeholderUrl;

  try {
    const parsed = new URL(trimmed, 'http://local.invalid');
    const isLocalImageSource =
      parsed.origin === 'http://local.invalid' &&
      (parsed.pathname.startsWith('/blog/') || parsed.pathname.startsWith('/lore/'));
    if (isLocalImageSource && !hasValidFingerprint(parsed)) return placeholderUrl;
  } catch {
    return placeholderUrl;
  }

  return transformPostImageUrl(trimmed);
}

export function toLoreImageApiUrl(rawPath: string): string | null {
  return getTokenImageApiUrl(rawPath, 'lore');
}

export function toPostImageApiUrl(rawPath: string): string | null {
  return getTokenImageApiUrl(rawPath, 'lore') ?? getTokenImageApiUrl(rawPath, 'shared');
}
