import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { extractPaletteFromImage } from './artPalette';

let testWindow: Window;
const originalGlobals = new Map<string, unknown>();
const requestedSrcs: string[] = [];

beforeEach(() => {
  requestedSrcs.length = 0;
  testWindow = new Window({ url: 'http://localhost:3000' });
  const assignments: Record<string, unknown> = {
    window: testWindow,
    document: testWindow.document,
    Image: class {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(url: string) {
        requestedSrcs.push(url);
        queueMicrotask(() => this.onerror?.());
      }
    },
  };
  for (const [key, value] of Object.entries(assignments)) {
    originalGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
});

afterEach(() => {
  for (const [key, value] of originalGlobals.entries()) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  originalGlobals.clear();
});

describe('extractPaletteFromImage', () => {
  test('requests tiny tier for fingerprinted API image URLs', async () => {
    const apiUrl = `/api/blog-images/2026-12-25.png?v=${'a'.repeat(64)}`;
    await extractPaletteFromImage(apiUrl);
    expect(requestedSrcs).toEqual([`${apiUrl}&tier=tiny`]);
  });

  test('leaves external URLs unchanged', async () => {
    const externalUrl = 'https://example.com/art.png';
    await extractPaletteFromImage(externalUrl);
    expect(requestedSrcs).toEqual([externalUrl]);
  });
});
