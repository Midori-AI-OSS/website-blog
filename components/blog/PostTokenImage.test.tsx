import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { type HTMLDivElement as HappyDOMDivElement, Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PostTokenImage } from './PostTokenImage';

let testWindow: Window;
let container: HappyDOMDivElement;
let root: Root;
const originalGlobals = new Map<string, unknown>();

function installDom() {
  testWindow = new Window({ url: 'http://localhost:3000/blog/2026-12-16' });
  const assignments: Record<string, unknown> = {
    window: testWindow,
    document: testWindow.document,
    navigator: testWindow.navigator,
    Node: testWindow.Node,
    Text: testWindow.Text,
    HTMLElement: testWindow.HTMLElement,
    HTMLDivElement: testWindow.HTMLDivElement,
    HTMLImageElement: testWindow.HTMLImageElement,
    Event: testWindow.Event,
    MutationObserver: testWindow.MutationObserver,
    SyntaxError,
    getComputedStyle: testWindow.getComputedStyle.bind(testWindow),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(assignments)) {
    originalGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
  (testWindow as Window & { SyntaxError?: typeof SyntaxError }).SyntaxError = SyntaxError;
}

function restoreDom() {
  for (const [key, value] of originalGlobals.entries()) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  originalGlobals.clear();
}

describe('PostTokenImage', () => {
  beforeEach(() => {
    installDom();
    container = testWindow.document.createElement('div');
    testWindow.document.body.appendChild(container);
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    restoreDom();
  });

  test('renders portrait tokens with tiny blurred backdrop, skeleton, and full-res foreground', async () => {
    const src = `/api/shared-images/2026-12-16/wrapped-gift.png?v=${'a'.repeat(64)}`;
    await act(async () => {
      root.render(
        <PostTokenImage
          src={src}
          alt="wrapped gift"
          intrinsicSize={{ width: 941, height: 1671 }}
        />,
      );
    });

    const wrapper = container.querySelector('[data-post-token-image="true"]');
    expect(wrapper?.getAttribute('data-image-orientation')).toBe('portrait');
    expect(wrapper?.getAttribute('data-image-state')).toBe('loading');
    expect(container.querySelector('[data-image-skeleton="true"]')).not.toBeNull();

    const backdrop = container.querySelector('img[data-post-image-layer="backdrop"]');
    expect(backdrop?.getAttribute('src')).toBe(`${src}&tier=tiny`);

    const foreground = container.querySelector('img[data-post-image-layer="foreground"]');
    expect(foreground?.getAttribute('src')).toBe(src);

    await act(async () => {
      foreground?.dispatchEvent(new testWindow.Event('load'));
    });

    expect(wrapper?.getAttribute('data-image-state')).toBe('loaded');
    // Skeleton stays mounted underneath while full-res opacity crossfade runs (zero flash).
    expect(container.querySelector('[data-image-skeleton="true"]')).not.toBeNull();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 440));
    });

    expect(container.querySelector('[data-image-skeleton="true"]')).toBeNull();
    expect(container.querySelectorAll('img[data-post-image-layer="preview"]')).toHaveLength(0);
  });

  test('renders landscape tokens without a blurred side backdrop', async () => {
    const src = `/api/shared-images/2026-12-25/nova-third-chair-hovering-tour.png?v=${'b'.repeat(64)}`;
    await act(async () => {
      root.render(
        <PostTokenImage
          src={src}
          alt="nova third chair"
          intrinsicSize={{ width: 1672, height: 941 }}
        />,
      );
    });

    const wrapper = container.querySelector('[data-post-token-image="true"]');
    expect(wrapper?.getAttribute('data-image-orientation')).toBe('landscape');
    expect(container.querySelector('img[data-post-image-layer="backdrop"]')).toBeNull();
    expect(
      container.querySelector('img[data-post-image-layer="foreground"]')?.getAttribute('src'),
    ).toBe(src);
  });

  test('mounts progressive tiny and mid previews only after delay when full-res has not loaded', async () => {
    const src = `/api/shared-images/2026-12-25/nova-third-chair-hovering-tour.png?v=${'c'.repeat(64)}`;
    await act(async () => {
      root.render(
        <PostTokenImage
          src={src}
          alt="nova third chair"
          intrinsicSize={{ width: 1672, height: 941 }}
        />,
      );
    });

    // Immediately: no previews requested (fast path for cached full-res images)
    expect(container.querySelectorAll('img[data-post-image-layer="preview"]')).toHaveLength(0);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    const previews = [...container.querySelectorAll('img[data-post-image-layer="preview"]')];
    expect(previews).toHaveLength(2);
    expect(previews[0]?.getAttribute('src')).toBe(`${src}&tier=tiny`);
    expect(previews[1]?.getAttribute('src')).toBe(`${src}&tier=md`);

    const foreground = container.querySelector('img[data-post-image-layer="foreground"]');
    await act(async () => {
      foreground?.dispatchEvent(new testWindow.Event('load'));
    });

    // Temporary previews stay mounted during the crossfade so md -> full never flashes.
    expect(container.querySelectorAll('img[data-post-image-layer="preview"]')).toHaveLength(2);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 440));
    });

    // Temporary previews unmount once the crossfade completes.
    expect(container.querySelectorAll('img[data-post-image-layer="preview"]')).toHaveLength(0);
    expect(foreground?.getAttribute('src')).toBe(src);
  });

  test('walks error fallback chain from gameCoverImage to placeholderImageUrl', async () => {
    const src = `/api/shared-images/2026-12-16/missing.png?v=${'d'.repeat(64)}`;
    const gameCover = `/api/lore-images/game-cover.png?v=${'e'.repeat(64)}`;
    const placeholder = `/api/blog-images/placeholder.png?v=${'f'.repeat(64)}`;

    await act(async () => {
      root.render(
        <PostTokenImage
          src={src}
          alt="missing"
          gameCoverImage={gameCover}
          placeholderImageUrl={placeholder}
        />,
      );
    });

    const getForeground = () => container.querySelector('img[data-post-image-layer="foreground"]');
    await act(async () => {
      getForeground()?.dispatchEvent(new testWindow.Event('error'));
    });
    expect(getForeground()?.getAttribute('src')).toBe(gameCover);

    await act(async () => {
      getForeground()?.dispatchEvent(new testWindow.Event('error'));
    });
    expect(getForeground()?.getAttribute('src')).toBe(placeholder);

    await act(async () => {
      getForeground()?.dispatchEvent(new testWindow.Event('load'));
    });
    expect(
      container.querySelector('[data-post-token-image="true"]')?.getAttribute('data-image-state'),
    ).toBe('loaded');
  });
});
