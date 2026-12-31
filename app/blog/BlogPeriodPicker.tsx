'use client';

import { keyframes } from '@emotion/react';
import { Box, Stack, Typography } from '@mui/joy';
import { ChevronDown, ChevronRight } from 'lucide-react';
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

export interface PeriodPickerItem {
  slug: string;
  year?: number;
  title: string;
  coverUrl: string | null;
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

  const renderMonthPill = (period: PeriodPickerItem, nested = false) => {
    const isActive = activeSlug === period.slug;
    const timing = breatheTimings.get(period.slug) ?? { dur: 5, delay: 0 };
    const coverFailed = coverErrors.has(period.slug);
    const effectiveCover = loadArtwork && !coverFailed && period.coverUrl ? period.coverUrl : null;

    return (
      <Box
        key={period.slug}
        sx={
          windowing || nested
            ? {
                animation: `${slideIn} 0.25s ease-out`,
                '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
              }
            : undefined
        }
      >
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
        left: 16,
        top: '50%',
        display: { xs: 'none', xl: 'flex' },
        maxHeight: 'calc(100vh - 140px)',
        overflowY: 'auto',
        scrollbarWidth: 'none',
        '&::-webkit-scrollbar': { display: 'none' },
        p: '4px',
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

            return (
              <Stack key={yearKey} spacing={0.75} alignItems="flex-start">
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
                    gap: 0.5,
                    border: 0,
                    font: 'inherit',
                    WebkitAppearance: 'none',
                    MozAppearance: 'none',
                    transition: 'box-shadow 0.2s ease, filter 0.2s ease',
                    ...(!effectiveCover && { bgcolor: '#6d28d9' }),
                    ...(!isExpanded &&
                      hasActiveChild && {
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
                      bgcolor: isExpanded ? 'rgba(0,0,0,0.42)' : 'rgba(0,0,0,0.5)',
                      borderRadius: 9999,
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
                      gap: 0.5,
                      color: 'common.white',
                      animation: `${breathePulseInverse} ${timing.dur}s ease-in-out ${timing.delay}s infinite`,
                      '@media (prefers-reduced-motion: reduce)': {
                        animation: 'none',
                      },
                    }}
                  >
                    {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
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

                {isExpanded && (
                  <Stack id={controlsId} spacing={0.75} sx={{ pl: 1.5 }}>
                    {group.periods.map((period) => renderMonthPill(period, true))}
                  </Stack>
                )}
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
