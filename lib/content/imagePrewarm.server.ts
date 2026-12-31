import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { getFileFingerprint } from './imageFingerprint.server';
import type { ImageVariantTier } from './imageUrl';
import {
  getOrCreateImageVariant,
  hasActiveImageRequests,
  hasImageVariantOnDisk,
} from './imageVariants.server';

const STARTUP_DELAY_MS = 10_000;
const IDLE_POLL_MS = 500;
const BETWEEN_ENCODE_PAUSE_MS = 150;
const PREWARM_TIERS: readonly ImageVariantTier[] = ['tiny', 'sm', 'md'];
const IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp)$/i;
const GLOBAL_STATE_KEY = '__midoriaiImagePrewarmState__';

interface PrewarmState {
  started: boolean;
  startupTimer: ReturnType<typeof setTimeout> | null;
}

function getPrewarmState(): PrewarmState {
  const g = globalThis as typeof globalThis & Record<string, unknown>;
  const existing = g[GLOBAL_STATE_KEY];
  if (existing && typeof existing === 'object') {
    return existing as PrewarmState;
  }
  const created: PrewarmState = {
    started: false,
    startupTimer: null,
  };
  g[GLOBAL_STATE_KEY] = created;
  return created;
}

function sleepUnref(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer === 'object' && timer && 'unref' in timer) {
      timer.unref();
    }
  });
}

function getContentType(filepath: string): string {
  const ext = filepath.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    default:
      return 'application/octet-stream';
  }
}

interface ImageFileEntry {
  filepath: string;
  mtimeMs: number;
}

async function collectImages(dir: string, out: ImageFileEntry[]): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectImages(fullPath, out);
    } else if (entry.isFile() && IMAGE_EXTENSION_RE.test(entry.name)) {
      try {
        const info = await stat(fullPath);
        out.push({ filepath: fullPath, mtimeMs: info.mtimeMs });
      } catch {
        // Ignore files removed during scan.
      }
    }
  }
}

async function waitUntilIdle(): Promise<void> {
  while (hasActiveImageRequests()) {
    await sleepUnref(IDLE_POLL_MS);
  }
}

async function runPrewarmPass(): Promise<void> {
  sharp.concurrency(1);
  const root = process.cwd();
  const dirs = [join(root, 'public/blog'), join(root, 'public/shared'), join(root, 'public/lore')];
  const files: ImageFileEntry[] = [];

  for (const dir of dirs) {
    await collectImages(dir, files);
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const file of files) {
    try {
      await waitUntilIdle();
      const fingerprint = await getFileFingerprint(file.filepath);
      const contentType = getContentType(file.filepath);

      for (const tier of PREWARM_TIERS) {
        if (await hasImageVariantOnDisk(fingerprint, tier)) continue;
        await waitUntilIdle();
        await getOrCreateImageVariant({
          filepath: file.filepath,
          fingerprint,
          tier,
          originalContentType: contentType,
        });
        await sleepUnref(BETWEEN_ENCODE_PAUSE_MS);
      }
    } catch (error) {
      console.error(`Idle image prewarm skipped ${file.filepath}:`, error);
    }
  }
}

export function startIdleImagePrewarm(): void {
  if (
    (process.env.NEXT_RUNTIME && process.env.NEXT_RUNTIME !== 'nodejs') ||
    process.env.NODE_ENV === 'test' ||
    process.env.BUN_TEST ||
    process.env.NEXT_PHASE === 'phase-production-build'
  ) {
    return;
  }

  const state = getPrewarmState();
  if (state.started) return;
  state.started = true;

  const timer = setTimeout(() => {
    state.startupTimer = null;
    void runPrewarmPass();
  }, STARTUP_DELAY_MS);
  if (typeof timer === 'object' && timer && 'unref' in timer) {
    timer.unref();
  }
  state.startupTimer = timer;
}
