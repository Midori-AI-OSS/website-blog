import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { ImageVariantTier } from './imageUrl';

export const DEFAULT_IMAGE_VARIANT_CACHE_DIR = join(tmpdir(), 'website-blog-image-cache');
export const IMAGE_VARIANT_DISK_BUDGET_BYTES = 512 * 1024 * 1024;
const PRUNE_INTERVAL_MS = 60_000;

export interface ImageVariantSpec {
  maxEdge: number;
  quality: number;
  cacheControl: string;
}

export const IMAGE_VARIANT_SPECS: Record<ImageVariantTier, ImageVariantSpec> = {
  tiny: {
    maxEdge: 64,
    quality: 40,
    cacheControl: 'public, max-age=31536000, immutable',
  },
  sm: {
    maxEdge: 480,
    quality: 75,
    cacheControl: 'public, max-age=31536000, immutable',
  },
  md: {
    maxEdge: 1080,
    quality: 82,
    cacheControl: 'no-store',
  },
};

export interface ImageVariantResult {
  data: Buffer;
  contentType: string;
}

interface ImageRequestState {
  activeRequests: number;
  inFlight: Map<string, Promise<ImageVariantResult>>;
  lastPruneAt: number;
  pruneInFlight: Promise<void> | null;
}

const GLOBAL_STATE_KEY = '__midoriaiImageVariantState__';

function getVariantState(): ImageRequestState {
  const g = globalThis as typeof globalThis & Record<string, unknown>;
  const existing = g[GLOBAL_STATE_KEY];
  if (existing && typeof existing === 'object') {
    return existing as ImageRequestState;
  }
  const created: ImageRequestState = {
    activeRequests: 0,
    inFlight: new Map(),
    lastPruneAt: 0,
    pruneInFlight: null,
  };
  g[GLOBAL_STATE_KEY] = created;
  return created;
}

export function beginImageRequest(): void {
  getVariantState().activeRequests += 1;
}

export function endImageRequest(): void {
  const state = getVariantState();
  state.activeRequests = Math.max(0, state.activeRequests - 1);
}

export function hasActiveImageRequests(): boolean {
  return getVariantState().activeRequests > 0;
}

export function getActiveImageRequestCount(): number {
  return getVariantState().activeRequests;
}

export function parseImageVariantTier(values: string[]): {
  tier: ImageVariantTier | null;
  valid: boolean;
} {
  if (values.length === 0) return { tier: null, valid: true };
  if (values.length !== 1) return { tier: null, valid: false };
  const raw = values[0];
  if (raw === 'tiny' || raw === 'sm' || raw === 'md') {
    return { tier: raw, valid: true };
  }
  return { tier: null, valid: false };
}

export function getImageVariantDiskPath(
  fingerprint: string,
  tier: ImageVariantTier,
  cacheDir: string = DEFAULT_IMAGE_VARIANT_CACHE_DIR,
): string {
  const normalized = fingerprint.toLowerCase();
  return join(cacheDir, normalized.slice(0, 2), normalized, `${tier}.webp`);
}

export async function hasImageVariantOnDisk(
  fingerprint: string,
  tier: ImageVariantTier,
  cacheDir: string = DEFAULT_IMAGE_VARIANT_CACHE_DIR,
): Promise<boolean> {
  try {
    await access(getImageVariantDiskPath(fingerprint, tier, cacheDir));
    return true;
  } catch {
    return false;
  }
}

interface DiskFileEntry {
  path: string;
  size: number;
  mtimeMs: number;
}

async function collectDiskFiles(dir: string, out: DiskFileEntry[]): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectDiskFiles(fullPath, out);
    } else if (entry.isFile() && entry.name.endsWith('.webp')) {
      try {
        const info = await stat(fullPath);
        out.push({ path: fullPath, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        // Ignore files removed concurrently.
      }
    }
  }
}

export async function pruneImageVariantCache(
  cacheDir: string = DEFAULT_IMAGE_VARIANT_CACHE_DIR,
  budgetBytes: number = IMAGE_VARIANT_DISK_BUDGET_BYTES,
): Promise<number> {
  const files: DiskFileEntry[] = [];
  await collectDiskFiles(cacheDir, files);
  let totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes <= budgetBytes) return 0;

  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let removed = 0;
  for (const file of files) {
    if (totalBytes <= budgetBytes) break;
    try {
      await unlink(file.path);
      totalBytes -= file.size;
      removed += 1;
    } catch {
      // Ignore files removed concurrently.
    }
  }
  return removed;
}

function schedulePrune(cacheDir: string, budgetBytes: number): void {
  const state = getVariantState();
  const now = Date.now();
  if (state.pruneInFlight || now - state.lastPruneAt < PRUNE_INTERVAL_MS) return;
  state.lastPruneAt = now;
  state.pruneInFlight = pruneImageVariantCache(cacheDir, budgetBytes)
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      state.pruneInFlight = null;
    });
}

async function writeVariantAtomically(variantPath: string, data: Buffer): Promise<void> {
  const dir = join(variantPath, '..');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tempDir = await mkdtemp(join(dir, '.website-blog-image-variant-'));
  const tempPath = join(tempDir, 'variant.webp');
  try {
    await writeFile(tempPath, data, { flag: 'wx', mode: 0o600 });
    await rename(tempPath, variantPath);
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
}

export interface GetOrCreateImageVariantOptions {
  filepath: string;
  fingerprint: string;
  tier: ImageVariantTier;
  originalData?: Buffer;
  originalContentType: string;
  cacheDir?: string;
  diskBudgetBytes?: number;
}

export async function getOrCreateImageVariant({
  filepath,
  fingerprint,
  tier,
  originalData,
  originalContentType,
  cacheDir = DEFAULT_IMAGE_VARIANT_CACHE_DIR,
  diskBudgetBytes = IMAGE_VARIANT_DISK_BUDGET_BYTES,
}: GetOrCreateImageVariantOptions): Promise<ImageVariantResult> {
  const normalizedFingerprint = fingerprint.toLowerCase();
  const variantPath = getImageVariantDiskPath(normalizedFingerprint, tier, cacheDir);

  try {
    const cached = await readFile(variantPath);
    if (cached.byteLength > 0) {
      return { data: cached, contentType: 'image/webp' };
    }
  } catch {
    // Cache miss — generate below.
  }

  const state = getVariantState();
  const inflightKey = `${cacheDir}:${normalizedFingerprint}:${tier}`;
  const existingPromise = state.inFlight.get(inflightKey);
  if (existingPromise) return existingPromise;

  const work = (async (): Promise<ImageVariantResult> => {
    const sourceBuffer = originalData ?? (await readFile(filepath));
    const metadata = await sharp(sourceBuffer, { animated: true }).metadata();
    const isAnimated = (metadata.pages ?? 1) > 1;

    if (isAnimated && tier !== 'tiny') {
      return { data: sourceBuffer, contentType: originalContentType };
    }

    const spec = IMAGE_VARIANT_SPECS[tier];
    const encoded = await sharp(sourceBuffer, isAnimated ? { pages: 1 } : undefined)
      .rotate()
      .resize({
        width: spec.maxEdge,
        height: spec.maxEdge,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: spec.quality })
      .toBuffer();

    await writeVariantAtomically(variantPath, encoded).catch((error) => {
      console.error(`Unable to persist image variant ${variantPath}:`, error);
    });
    schedulePrune(cacheDir, diskBudgetBytes);

    return { data: encoded, contentType: 'image/webp' };
  })();

  state.inFlight.set(inflightKey, work);
  try {
    return await work;
  } finally {
    state.inFlight.delete(inflightKey);
  }
}

export function resetImageVariantStateForTests(): void {
  const state = getVariantState();
  state.activeRequests = 0;
  state.inFlight.clear();
  state.lastPruneAt = 0;
  state.pruneInFlight = null;
}
