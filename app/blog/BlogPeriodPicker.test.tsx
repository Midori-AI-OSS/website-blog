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
  getPeriodBreatheTiming,
  groupPickerPeriodsByYear,
} from './BlogPeriodPicker';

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
    expect(toggle2027?.getAttribute('aria-expanded')).toBe('true');
    expect(toggle2026?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('#year-periods-2027')).not.toBeNull();
    expect(container.querySelector('#year-periods-2026')).toBeNull();

    await act(async () => {
      toggle2026?.click();
    });

    expect(toggle2027?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle2026?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('#year-periods-2027')).toBeNull();
    expect(container.querySelector('#year-periods-2026')?.textContent).toContain('Dec');
    expect(container.querySelector('#year-periods-2026')?.textContent).toContain('Nov');
  });
});
