import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  type HTMLButtonElement as HappyDOMButtonElement,
  type HTMLDivElement as HappyDOMDivElement,
  Window,
} from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  BlogPeriodPicker,
  buildSpringInLinearEasing,
  buildWindUpOutLinearEasing,
  getMonthPillMotion,
  getPeriodBreatheTiming,
  getYearCollapseTiming,
  groupPickerPeriodsByYear,
} from './BlogPeriodPicker';

function parseLinearStops(easing: string): number[] {
  expect(easing.startsWith('linear(')).toBe(true);
  expect(easing.endsWith(')')).toBe(true);
  return easing
    .slice('linear('.length, -1)
    .split(',')
    .map((part) => Number(part.trim()));
}

describe('BlogPeriodPicker', () => {
  test('uses deterministic breathing timings for the same period slug', () => {
    expect(getPeriodBreatheTiming('2026-07')).toEqual(getPeriodBreatheTiming('2026-07'));
    expect(getPeriodBreatheTiming('2026-07')).not.toEqual(getPeriodBreatheTiming('2026-06'));
  });

  test('renders flat month buttons when only one year exists', () => {
    const html = renderToStaticMarkup(
      <BlogPeriodPicker
        periods={[
          { slug: '2026-12', year: 2026, title: 'Dec', coverUrl: '/blog/years/2026/dec.png' },
          { slug: '2026-11', year: 2026, title: 'Nov', coverUrl: '/blog/years/2026/nov.png' },
        ]}
      />,
    );

    expect(html).toContain('<button');
    expect(html).toContain('type="button"');
    expect(html).not.toContain('data-year-toggle');
    expect(html).toContain('Dec');
    expect(html).toContain('Nov');
  });

  test('groups periods by year descending', () => {
    const groups = groupPickerPeriodsByYear([
      { slug: '2026-12', year: 2026, title: 'Dec', coverUrl: '/dec-2026.png' },
      { slug: '2027-01', year: 2027, title: 'Jan', coverUrl: '/jan-2027.png' },
      { slug: '2026-11', year: 2026, title: 'Nov', coverUrl: null },
    ]);

    expect(groups.map((g) => g.year)).toEqual([2027, 2026]);
    expect(groups[0]?.coverUrl).toBe('/jan-2027.png');
    expect(groups[1]?.periods.map((p) => p.title)).toEqual(['Dec', 'Nov']);
  });

  test('computes deterministic post-count-weighted spring motion with top-down unfold and bottom-up fold', () => {
    const low = getMonthPillMotion(
      { slug: '2026-05', year: 2026, title: 'May', coverUrl: null, postCount: 1 },
      1,
      5,
    );
    const lowRepeat = getMonthPillMotion(
      { slug: '2026-05', year: 2026, title: 'May', coverUrl: null, postCount: 1 },
      1,
      5,
    );
    const high = getMonthPillMotion(
      { slug: '2026-05', year: 2026, title: 'May', coverUrl: null, postCount: 12 },
      1,
      5,
    );

    expect(low).toEqual(lowRepeat);
    expect(high.overshootPx).toBeGreaterThan(low.overshootPx);
    expect(high.enterDurationMs).toBeGreaterThan(low.enterDurationMs);

    const fiveItems = ['2026-08', '2026-07', '2026-06', '2026-05', '2026-04'].map((slug, index) =>
      getMonthPillMotion({ slug, year: 2026, title: slug, coverUrl: null, postCount: 5 }, index, 5),
    );
    expect(fiveItems[0]?.enterDelayMs).toBe(0);
    expect(fiveItems[4]?.exitDelayMs).toBe(0);
    for (let i = 1; i < fiveItems.length; i++) {
      expect(fiveItems[i]?.enterDelayMs).toBeGreaterThan(fiveItems[i - 1]?.enterDelayMs ?? 0);
      expect(fiveItems[i - 1]?.exitDelayMs).toBeGreaterThan(fiveItems[i]?.exitDelayMs ?? 0);
    }

    const springEasing = buildSpringInLinearEasing(14);
    expect(springEasing.startsWith('linear(0,')).toBe(true);
    expect(springEasing.endsWith(', 1)')).toBe(true);
    const springStops = parseLinearStops(springEasing);
    const peakIndex = springStops.reduce(
      (bestIdx, val, idx, arr) => (val > (arr[bestIdx] ?? 0) ? idx : bestIdx),
      0,
    );
    expect(springStops[peakIndex]).toBeGreaterThan(1.05);
    expect(springStops.slice(peakIndex + 1).some((val) => val < 1)).toBe(true);

    const windUpEasing = buildWindUpOutLinearEasing(5);
    expect(windUpEasing.startsWith('linear(0,')).toBe(true);
    expect(windUpEasing.endsWith(', 1)')).toBe(true);
    expect(parseLinearStops(windUpEasing).some((val) => val < 0)).toBe(true);

    const collapseTiming = getYearCollapseTiming(fiveItems);
    expect(collapseTiming.collapseHeightDurMs).toBe(380);
    expect(collapseTiming.collapseHeightDelayMs).toBeGreaterThanOrEqual(90);
  });
});

describe('BlogPeriodPicker multi-year accordion', () => {
  let testWindow: Window;
  let container: HappyDOMDivElement;
  let root: Root;
  const originalGlobals = new Map<string, unknown>();

  beforeEach(() => {
    testWindow = new Window({ url: 'http://localhost:3000/blog' });
    const assignments: Record<string, unknown> = {
      window: testWindow,
      document: testWindow.document,
      navigator: testWindow.navigator,
      Node: testWindow.Node,
      Text: testWindow.Text,
      HTMLElement: testWindow.HTMLElement,
      HTMLDivElement: testWindow.HTMLDivElement,
      Event: testWindow.Event,
      MutationObserver: testWindow.MutationObserver,
      IntersectionObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      SyntaxError,
      getComputedStyle: testWindow.getComputedStyle.bind(testWindow),
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(assignments)) {
      originalGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
      (globalThis as Record<string, unknown>)[key] = value;
    }
    (testWindow as Window & { SyntaxError?: typeof SyntaxError }).SyntaxError = SyntaxError;
    container = testWindow.document.createElement('div');
    testWindow.document.body.appendChild(container);
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    for (const [key, value] of originalGlobals.entries()) {
      if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
      else (globalThis as Record<string, unknown>)[key] = value;
    }
    originalGlobals.clear();
  });

  test('expands newest year by default and switches accordion when older year is clicked', async () => {
    await act(async () => {
      root.render(
        <BlogPeriodPicker
          periods={[
            { slug: '2027-01', year: 2027, title: 'Jan', coverUrl: null },
            { slug: '2026-12', year: 2026, title: 'Dec', coverUrl: null },
            { slug: '2026-11', year: 2026, title: 'Nov', coverUrl: null },
          ]}
        />,
      );
    });

    const toggle2027 = container.querySelector<HappyDOMButtonElement>('[data-year-toggle="2027"]');
    const toggle2026 = container.querySelector<HappyDOMButtonElement>('[data-year-toggle="2026"]');
    const panel2027 = container.querySelector('#year-periods-2027');
    const panel2026 = container.querySelector('#year-periods-2026');
    const chevron2027 = container.querySelector('[data-year-chevron="2027"]');
    const chevron2026 = container.querySelector('[data-year-chevron="2026"]');

    expect(panel2027).not.toBeNull();
    expect(panel2026).not.toBeNull();
    expect(container.querySelector('[data-year-guide="2027"]')).not.toBeNull();
    expect(container.querySelector('[data-year-guide="2026"]')).not.toBeNull();

    expect(toggle2027?.getAttribute('aria-expanded')).toBe('true');
    expect(panel2027?.getAttribute('aria-hidden')).toBe('false');
    expect(panel2027?.hasAttribute('inert')).toBe(false);
    expect(chevron2027?.getAttribute('data-chevron-state')).toBe('hidden');

    expect(toggle2026?.getAttribute('aria-expanded')).toBe('false');
    expect(panel2026?.getAttribute('aria-hidden')).toBe('true');
    expect(panel2026?.hasAttribute('inert')).toBe(true);
    expect(chevron2026?.getAttribute('data-chevron-state')).toBe('visible');

    await act(async () => {
      toggle2026?.click();
    });

    expect(toggle2027?.getAttribute('aria-expanded')).toBe('false');
    expect(panel2027?.getAttribute('aria-hidden')).toBe('true');
    expect(panel2027?.hasAttribute('inert')).toBe(true);
    expect(chevron2027?.getAttribute('data-chevron-state')).toBe('visible');

    expect(toggle2026?.getAttribute('aria-expanded')).toBe('true');
    expect(panel2026?.getAttribute('aria-hidden')).toBe('false');
    expect(panel2026?.hasAttribute('inert')).toBe(false);
    expect(chevron2026?.getAttribute('data-chevron-state')).toBe('hidden');
    expect(panel2026?.textContent).toContain('Dec');
    expect(panel2026?.textContent).toContain('Nov');

    await act(async () => {
      toggle2026?.click();
    });

    expect(toggle2027?.getAttribute('aria-expanded')).toBe('false');
    expect(panel2027?.getAttribute('aria-hidden')).toBe('true');
    expect(panel2027?.hasAttribute('inert')).toBe(true);
    expect(chevron2027?.getAttribute('data-chevron-state')).toBe('visible');

    expect(toggle2026?.getAttribute('aria-expanded')).toBe('false');
    expect(panel2026?.getAttribute('aria-hidden')).toBe('true');
    expect(panel2026?.hasAttribute('inert')).toBe(true);
    expect(chevron2026?.getAttribute('data-chevron-state')).toBe('visible');
  });
});
