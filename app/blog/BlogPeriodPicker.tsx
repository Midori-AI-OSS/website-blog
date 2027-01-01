'use client';

import { keyframes } from '@emotion/react';
import { Box, Stack, Typography } from '@mui/joy';
import { ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNearViewport } from '@/components/blog/useNearViewport';

const VISIBLE_CAP = 10;
const HALF_WINDOW = Math.floor(VISIBLE_CAP / 2);

const breathePulse = keyframes`
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.04); }
`;

const breathePulseInverse = keyframes`
  0%, 100% { transform: scale(1); }
  50% { transform: scale(0.9615); }
`;

const slideIn = keyframes`
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
`;

export const OFFSCREEN_LEFT_PX = 190;
const DEFAULT_WINDUP_PX = 5;

export interface PeriodPickerItem {
  slug: string;
  year?: number;
  title: string;
  coverUrl: string | null;
  postCount?: number;
}

export interface MonthPillMotion {
  overshootPx: number;
  enterDurationMs: number;
  exitDurationMs: number;
  enterDelayMs: number;
  exitDelayMs: number;
  enterEasing: string;
  exitEasing: string;
}

interface PeriodPickerProps {
  periods: PeriodPickerItem[];
}

interface YearGroup {
  year: number;
  coverUrl: string | null;
  periods: PeriodPickerItem[];
}

function hashSlug(slug: string): number {
  let hash = 0;
  for (const char of slug) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash;
}

export function getPeriodBreatheTiming(slug: string): { dur: number; delay: number } {
  const hash = hashSlug(slug);
  return {
    dur: 3.5 + (hash % 300) / 100,
    delay: ((hash >>> 8) % 400) / 100,
  };
}

function getItemYear(item: PeriodPickerItem): number {
  if (typeof item.year === 'number' && Number.isFinite(item.year)) return item.year;
  const parsed = Number(item.slug.split('-')[0]);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function buildSpringInLinearEasing(
  overshootPx: number,
  distancePx = OFFSCREEN_LEFT_PX,
): string {
  const amp = Math.max(0, overshootPx) / Math.max(1, distancePx);
  const peakT = 0.46;
  const intervals = 24;
  const stops: number[] = [];

  for (let i = 0; i <= intervals; i++) {
    const t = i / intervals;
    let val: number;
    if (i === 0) {
      val = 0;
    } else if (i === intervals) {
      val = 1;
    } else if (t <= peakT) {
      const u = t / peakT;
      val = (1 + amp) * (1 - (1 - u) ** 2.4);
    } else {
      const v = (t - peakT) / (1 - peakT);
      const envelope = (1 - v) ** 2.2 * (1 + 2.2 * v);
      val = 1 + amp * envelope * Math.cos(2.4 * Math.PI * v);
    }
    stops.push(Number(val.toFixed(4)));
  }

  return `linear(${stops.join(', ')})`;
}

export function buildWindUpOutLinearEasing(
  windUpPx = DEFAULT_WINDUP_PX,
  distancePx = OFFSCREEN_LEFT_PX,
): string {
  const wind = Math.max(0, windUpPx) / Math.max(1, distancePx);
  const windT = 0.24;
  const intervals = 20;
  const stops: number[] = [];

  for (let i = 0; i <= intervals; i++) {
    const t = i / intervals;
    let val: number;
    if (i === 0) {
      val = 0;
    } else if (i === intervals) {
      val = 1;
    } else if (t <= windT) {
      const u = t / windT;
      val = -wind * Math.sin((Math.PI / 2) * u);
    } else {
      const v = (t - windT) / (1 - windT);
      val = -wind + (1 + wind) * v ** 2.1;
    }
    stops.push(Number(val.toFixed(4)));
  }

  return `linear(${stops.join(', ')})`;
}

export function getMonthPillMotion(
  item: PeriodPickerItem,
  index: number,
  totalCount: number,
): MonthPillMotion {
  const count = Math.max(1, item.postCount ?? 1);
  const momentum = Math.min(1, Math.log2(count) / Math.log2(12));
  const slugSeed = hashSlug(item.slug);
  const bounceJitter = ((slugSeed % 201) - 100) / 100;
  const durJitter = (((slugSeed >>> 8) % 201) - 100) / 100;
  const delayJitter = (((slugSeed >>> 16) % 201) - 100) / 100;

  const overshootPx = Number((11.5 + momentum * 3.6 + bounceJitter * 1.4).toFixed(2));
  const enterDurationMs = Math.round(395 + momentum * 55 + durJitter * 15);
  const exitDurationMs = Math.round(360 + durJitter * 15);

  const safeTotal = Math.max(1, totalCount);
  const stepMs = Math.min(56, Math.max(28, Math.round(220 / safeTotal)));
  const jitterMs = Math.round(delayJitter * 12);
  const enterDelayMs = index <= 0 ? 0 : Math.max(8, index * stepMs + jitterMs);
  const reverseIndex = Math.max(0, safeTotal - 1 - index);
  const exitDelayMs = reverseIndex <= 0 ? 0 : Math.max(8, reverseIndex * stepMs + jitterMs);

  return {
    overshootPx,
    enterDurationMs,
    exitDurationMs,
    enterDelayMs,
    exitDelayMs,
    enterEasing: buildSpringInLinearEasing(overshootPx),
    exitEasing: buildWindUpOutLinearEasing(),
  };
}

export function getYearCollapseTiming(motions: readonly MonthPillMotion[]): {
  collapseHeightDurMs: number;
  collapseHeightDelayMs: number;
} {
  const collapseHeightDurMs = 380;
  const maxExitEndMs = motions.reduce(
    (max, motion) => Math.max(max, motion.exitDelayMs + motion.exitDurationMs),
    0,
  );
  const collapseHeightDelayMs =
    motions.length === 0 ? 0 : Math.max(90, Math.round(maxExitEndMs - 360));
  return { collapseHeightDurMs, collapseHeightDelayMs };
}

export function groupPickerPeriodsByYear(periods: PeriodPickerItem[]): YearGroup[] {
  const byYear = new Map<number, PeriodPickerItem[]>();
  for (const period of periods) {
    const year = getItemYear(period);
    const list = byYear.get(year);
    if (list) list.push(period);
    else byYear.set(year, [period]);
  }

  return [...byYear.entries()]
    .sort(([a], [b]) => b - a)
    .map(([year, items]) => ({
      year,
      coverUrl: items.find((item) => item.coverUrl)?.coverUrl ?? null,
      periods: items,
    }));
}

export function BlogPeriodPicker({ periods }: PeriodPickerProps) {
  const { ref: containerRef, shouldLoad: loadArtwork } = useNearViewport<HTMLDivElement>(true);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [coverErrors, setCoverErrors] = useState<Set<string>>(new Set());

  const yearGroups = useMemo(() => groupPickerPeriodsByYear(periods), [periods]);
  const multiYear = yearGroups.length >= 2;
  const [expandedYear, setExpandedYear] = useState<number | null>(
    () => yearGroups[0]?.year ?? null,
  );

  useEffect(() => {
    if (!multiYear) return;
    setExpandedYear((current) => {
      if (current === null) return current;
      return yearGroups.some((group) => group.year === current)
        ? current
        : (yearGroups[0]?.year ?? null);
    });
  }, [multiYear, yearGroups]);

  const breatheTimings = useMemo(() => {
    const map = new Map<string, { dur: number; delay: number }>();
    for (const period of periods) {
      map.set(period.slug, getPeriodBreatheTiming(period.slug));
    }
    for (const group of yearGroups) {
      map.set(`year-${group.year}`, getPeriodBreatheTiming(`year-${group.year}`));
    }
    return map;
  }, [periods, yearGroups]);

  const yearMotionByYear = useMemo(() => {
    const map = new Map<
      number,
      {
        motions: MonthPillMotion[];
        collapseTiming: { collapseHeightDurMs: number; collapseHeightDelayMs: number };
      }
    >();
    for (const group of yearGroups) {
      const motions = group.periods.map((period, index) =>
        getMonthPillMotion(period, index, group.periods.length),
      );
      map.set(group.year, {
        motions,
        collapseTiming: getYearCollapseTiming(motions),
      });
    }
    return map;
  }, [yearGroups]);

  const visibleCount = Math.min(periods.length, VISIBLE_CAP);
  const windowing = !multiYear && periods.length > VISIBLE_CAP;

  const windowStart = useMemo(() => {
    if (!windowing || activeSlug === null) return 0;
    const activeIndex = periods.findIndex((g) => g.slug === activeSlug);
    if (activeIndex < 0) return 0;
    if (activeIndex <= 1) return 0;
    if (activeIndex >= periods.length - 2) return periods.length - VISIBLE_CAP;
    return activeIndex - HALF_WINDOW;
  }, [activeSlug, periods, windowing]);

  useEffect(() => {
    const ratios = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const slug = entry.target.id.replace('period-', '');
          ratios.set(slug, entry.intersectionRatio);
        }

        let bestSlug: string | null = null;
        let bestRatio = 0;
        for (const [slug, ratio] of ratios) {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestSlug = slug;
          }
        }
        setActiveSlug(bestSlug);
      },
      { threshold: [0, 0.25, 0.5, 0.75] },
    );

    for (const period of periods) {
      const el = document.getElementById(`period-${period.slug}`);
      if (el) observer.observe(el);
    }

    return () => observer.disconnect();
  }, [periods]);

  useEffect(() => {
    let prevScrollY = window.scrollY;
    let offset = 0;
    let rafId: number;

    const frame = () => {
      const currentScrollY = window.scrollY;
      const delta = currentScrollY - prevScrollY;
      offset += delta * -0.08;
      offset *= 0.94;
      prevScrollY = currentScrollY;

      if (containerRef.current) {
        containerRef.current.style.transform = `translateY(calc(-50% + ${offset}px))`;
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [containerRef]);

  const handleCoverError = (slug: string) => {
    setCoverErrors((prev) => {
      const next = new Set(prev);
      next.add(slug);
      return next;
    });
  };

  if (periods.length === 0) return null;

  const renderMonthPill = (
    period: PeriodPickerItem,
    nestedOptions?: { isExpanded: boolean; motion: MonthPillMotion },
  ) => {
    const isActive = activeSlug === period.slug;
    const timing = breatheTimings.get(period.slug) ?? { dur: 5, delay: 0 };
    const coverFailed = coverErrors.has(period.slug);
    const effectiveCover = loadArtwork && !coverFailed && period.coverUrl ? period.coverUrl : null;
    const nested = nestedOptions !== undefined;
    const wrapperSx = nestedOptions
      ? (() => {
          const { isExpanded, motion } = nestedOptions;
          const exitFadeDelayMs = motion.exitDelayMs + Math.round(motion.exitDurationMs * 0.55);
          const exitFadeDurMs = Math.max(90, Math.round(motion.exitDurationMs * 0.45));
          return {
            transform: isExpanded ? 'translateX(0px)' : `translateX(-${OFFSCREEN_LEFT_PX}px)`,
            opacity: isExpanded ? 1 : 0,
            transition: isExpanded
              ? `transform ${motion.enterDurationMs}ms ${motion.enterEasing} ${motion.enterDelayMs}ms, opacity 150ms ease-out ${motion.enterDelayMs}ms`
              : `transform ${motion.exitDurationMs}ms ${motion.exitEasing} ${motion.exitDelayMs}ms, opacity ${exitFadeDurMs}ms ease-in ${exitFadeDelayMs}ms`,
            willChange: 'transform, opacity',
            '@media (prefers-reduced-motion: reduce)': {
              transition: 'none',
            },
          };
        })()
      : windowing
        ? {
            animation: `${slideIn} 0.25s ease-out`,
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }
        : undefined;

    return (
      <Box key={period.slug} data-month-pill={nested ? period.slug : undefined} sx={wrapperSx}>
        <Box
          component="button"
          type="button"
          aria-label={`Jump to ${period.title} archive section`}
          aria-current={isActive ? 'location' : undefined}
          onClick={() => {
            document
              .getElementById(`period-${period.slug}`)
              ?.scrollIntoView({ behavior: 'smooth' });
          }}
          sx={{
            position: 'relative',
            overflow: 'hidden',
            borderRadius: 9999,
            width: 'auto',
            minWidth: nested ? 104 : 120,
            maxWidth: nested ? 144 : undefined,
            height: 28,
            px: 1.5,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            p: 0,
            border: 0,
            font: 'inherit',
            WebkitAppearance: 'none',
            MozAppearance: 'none',
            transition: 'box-shadow 0.2s ease, filter 0.2s ease',
            ...(!effectiveCover && { bgcolor: '#8b5cf6' }),
            ...(isActive && {
              boxShadow: '0 0 0 2px rgba(255,255,255,0.9)',
            }),
            '&:hover': {
              filter: 'brightness(1.15)',
            },
            '&:focus-visible': {
              outline: '2px solid rgba(255,255,255,0.95)',
              outlineOffset: '2px',
            },
            animation: `${breathePulse} ${timing.dur}s ease-in-out ${timing.delay}s infinite`,
            '@media (prefers-reduced-motion: reduce)': {
              animation: 'none',
            },
            ...(effectiveCover && {
              '&::before': {
                content: '""',
                position: 'absolute',
                inset: -4,
                backgroundImage: `url(${effectiveCover})`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
                filter: 'blur(8px)',
                zIndex: 0,
              },
            }),
            '&::after': {
              content: '""',
              position: 'absolute',
              inset: 0,
              bgcolor: 'rgba(0,0,0,0.35)',
              borderRadius: 9999,
              zIndex: 1,
            },
          }}
        >
          {loadArtwork && period.coverUrl && !coverFailed && (
            <Box
              component="img"
              src={period.coverUrl}
              alt=""
              onError={() => handleCoverError(period.slug)}
              sx={{ display: 'none' }}
            />
          )}
          <Typography
            level="body-xs"
            sx={{
              position: 'relative',
              zIndex: 2,
              color: 'common.white',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              animation: `${breathePulseInverse} ${timing.dur}s ease-in-out ${timing.delay}s infinite`,
              '@media (prefers-reduced-motion: reduce)': {
                animation: 'none',
              },
            }}
          >
            {period.title}
          </Typography>
        </Box>
      </Box>
    );
  };

  const visiblePeriods = windowing
    ? periods.slice(windowStart, windowStart + visibleCount)
    : periods;

  return (
    <Box
      ref={containerRef}
      sx={{
        position: 'fixed',
        left: 0,
        top: '50%',
        display: { xs: 'none', xl: 'flex' },
        maxHeight: 'calc(100vh - 140px)',
        overflowY: 'auto',
        overflowX: 'hidden',
        scrollbarWidth: 'none',
        '&::-webkit-scrollbar': { display: 'none' },
        pl: '20px',
        pr: '24px',
        py: '4px',
        zIndex: 1000,
      }}
    >
      {multiYear ? (
        <Stack spacing={1} alignItems="flex-start">
          {yearGroups.map((group) => {
            const isExpanded = expandedYear === group.year;
            const yearKey = `year-${group.year}`;
            const timing = breatheTimings.get(yearKey) ?? { dur: 5, delay: 0 };
            const coverFailed = coverErrors.has(yearKey);
            const effectiveCover =
              loadArtwork && !coverFailed && group.coverUrl ? group.coverUrl : null;
            const hasActiveChild =
              activeSlug !== null && group.periods.some((period) => period.slug === activeSlug);
            const yearLabel = String(group.year).padStart(4, '0');
            const controlsId = `year-periods-${group.year}`;
            const yearMotion = yearMotionByYear.get(group.year) ?? {
              motions: group.periods.map((period, index) =>
                getMonthPillMotion(period, index, group.periods.length),
              ),
              collapseTiming: { collapseHeightDurMs: 380, collapseHeightDelayMs: 90 },
            };
            const { motions, collapseTiming } = yearMotion;

            return (
              <Stack key={yearKey} spacing={0} alignItems="flex-start">
                <Box
                  component="button"
                  type="button"
                  data-year-toggle={yearLabel}
                  aria-expanded={isExpanded}
                  aria-controls={controlsId}
                  aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${yearLabel} archive months`}
                  onClick={() => {
                    setExpandedYear((prev) => (prev === group.year ? null : group.year));
                  }}
                  sx={{
                    position: 'relative',
                    overflow: 'hidden',
                    borderRadius: 9999,
                    minWidth: 120,
                    height: 30,
                    px: 1.25,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: 0,
                    font: 'inherit',
                    WebkitAppearance: 'none',
                    MozAppearance: 'none',
                    transition: 'box-shadow 380ms ease, filter 0.2s ease',
                    boxShadow:
                      !isExpanded && hasActiveChild
                        ? '0 0 0 2px rgba(255,255,255,0.9)'
                        : '0 0 0 2px rgba(255,255,255,0)',
                    ...(!effectiveCover && { bgcolor: '#6d28d9' }),
                    '&:hover': {
                      filter: 'brightness(1.15)',
                    },
                    '&:focus-visible': {
                      outline: '2px solid rgba(255,255,255,0.95)',
                      outlineOffset: '2px',
                    },
                    animation: `${breathePulse} ${timing.dur}s ease-in-out ${timing.delay}s infinite`,
                    '@media (prefers-reduced-motion: reduce)': {
                      animation: 'none',
                      transition: 'none',
                      '&::after': {
                        transition: 'none',
                      },
                    },
                    ...(effectiveCover && {
                      '&::before': {
                        content: '""',
                        position: 'absolute',
                        inset: -4,
                        backgroundImage: `url(${effectiveCover})`,
                        backgroundSize: 'cover',
                        backgroundPosition: 'center',
                        filter: 'blur(8px)',
                        zIndex: 0,
                      },
                    }),
                    '&::after': {
                      content: '""',
                      position: 'absolute',
                      inset: 0,
                      bgcolor: isExpanded ? 'rgba(0,0,0,0.42)' : 'rgba(0,0,0,0.5)',
                      borderRadius: 9999,
                      transition: 'background-color 380ms ease',
                      zIndex: 1,
                    },
                  }}
                >
                  {loadArtwork && group.coverUrl && !coverFailed && (
                    <Box
                      component="img"
                      src={group.coverUrl}
                      alt=""
                      onError={() => handleCoverError(yearKey)}
                      sx={{ display: 'none' }}
                    />
                  )}
                  <Box
                    component="span"
                    sx={{
                      position: 'relative',
                      zIndex: 2,
                      display: 'inline-flex',
                      alignItems: 'center',
                      color: 'common.white',
                      animation: `${breathePulseInverse} ${timing.dur}s ease-in-out ${timing.delay}s infinite`,
                      '@media (prefers-reduced-motion: reduce)': {
                        animation: 'none',
                      },
                    }}
                  >
                    <Box
                      component="span"
                      data-year-chevron={yearLabel}
                      data-chevron-state={isExpanded ? 'hidden' : 'visible'}
                      aria-hidden="true"
                      sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'flex-start',
                        overflow: 'hidden',
                        flexShrink: 0,
                        width: isExpanded ? '0px' : '18px',
                        opacity: isExpanded ? 0 : 1,
                        transform: isExpanded
                          ? 'scale(0.25) translateX(-4px)'
                          : 'scale(1) translateX(0px)',
                        transformOrigin: 'left center',
                        transition:
                          'width 360ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease, transform 340ms cubic-bezier(0.34, 1.35, 0.64, 1)',
                        '@media (prefers-reduced-motion: reduce)': {
                          transition: 'none',
                        },
                      }}
                    >
                      <ChevronRight size={14} />
                    </Box>
                    <Typography
                      level="body-xs"
                      sx={{
                        color: 'common.white',
                        fontWeight: 700,
                        letterSpacing: '0.02em',
                      }}
                    >
                      {yearLabel}
                    </Typography>
                  </Box>
                </Box>

                <Box
                  sx={{
                    display: 'grid',
                    gridTemplateRows: isExpanded ? '1fr' : '0fr',
                    transition: isExpanded
                      ? 'grid-template-rows 420ms cubic-bezier(0.22, 1, 0.36, 1) 0ms'
                      : `grid-template-rows ${collapseTiming.collapseHeightDurMs}ms cubic-bezier(0.4, 0, 0.2, 1) ${collapseTiming.collapseHeightDelayMs}ms`,
                    '@media (prefers-reduced-motion: reduce)': {
                      transition: 'none',
                    },
                    ml: '-20px',
                    mr: '-24px',
                    pointerEvents: isExpanded ? 'auto' : 'none',
                  }}
                >
                  <Box
                    sx={{
                      minHeight: 0,
                      overflow: 'hidden',
                      pl: '20px',
                      pr: '24px',
                    }}
                  >
                    <Box
                      id={controlsId}
                      aria-hidden={!isExpanded}
                      inert={!isExpanded || undefined}
                      sx={{
                        position: 'relative',
                        pt: 0.75,
                        pb: '4px',
                        pl: 1.5,
                      }}
                    >
                      <Box
                        aria-hidden="true"
                        data-year-guide={yearLabel}
                        sx={{
                          position: 'absolute',
                          left: 5,
                          top: 10,
                          bottom: 8,
                          width: '2px',
                          borderRadius: 9999,
                          background:
                            'linear-gradient(180deg, rgba(196, 181, 253, 0.55) 0%, rgba(139, 92, 246, 0.32) 70%, rgba(139, 92, 246, 0.08) 100%)',
                          transformOrigin: 'top center',
                          transform: isExpanded ? 'scaleY(1)' : 'scaleY(0)',
                          opacity: isExpanded ? 1 : 0,
                          transition: isExpanded
                            ? 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms ease'
                            : 'transform 360ms cubic-bezier(0.4, 0, 0.2, 1) 60ms, opacity 260ms ease 100ms',
                          '@media (prefers-reduced-motion: reduce)': {
                            transition: 'none',
                          },
                        }}
                      />
                      <Stack spacing={0.75}>
                        {group.periods.map((period, index) =>
                          renderMonthPill(period, {
                            isExpanded,
                            // biome-ignore lint/style/noNonNullAssertion: motions array matches group.periods 1:1
                            motion: motions[index]!,
                          }),
                        )}
                      </Stack>
                    </Box>
                  </Box>
                </Box>
              </Stack>
            );
          })}
        </Stack>
      ) : (
        <Stack spacing={1}>{visiblePeriods.map((period) => renderMonthPill(period))}</Stack>
      )}
    </Box>
  );
}
