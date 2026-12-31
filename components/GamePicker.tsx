'use client';

import { keyframes } from '@emotion/react';
import { Box, Stack, Typography } from '@mui/joy';
import { useEffect, useMemo, useRef, useState } from 'react';
import { withImageTier } from '@/lib/content/imageUrl';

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

function hashGameSlug(slug: string): number {
  let hash = 2166136261;
  for (const character of slug) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  }
  return hash >>> 0;
}

export interface GamePickerGame {
  slug: string;
  title: string;
  coverUrl: string | null;
}

interface GamePickerProps {
  games: GamePickerGame[];
}

export function GamePicker({ games }: GamePickerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);

  /* ── Stable per-game breathing timings ───────────────── */
  const breatheTimings = useMemo(() => {
    const map = new Map<string, { dur: number; delay: number }>();
    for (const game of games) {
      const hash = hashGameSlug(game.slug);
      map.set(game.slug, {
        dur: 3.5 + (hash % 3000) / 1000,
        delay: ((hash >>> 12) % 4000) / 1000,
      });
    }
    return map;
  }, [games]);

  /* ── Sliding window ───────────────────────────────────── */
  const visibleCount = Math.min(games.length, VISIBLE_CAP);
  const windowing = games.length > VISIBLE_CAP;

  const windowStart = useMemo(() => {
    if (!windowing || activeSlug === null) return 0;
    const activeIndex = games.findIndex((g) => g.slug === activeSlug);
    if (activeIndex < 0) return 0;
    if (activeIndex <= 1) return 0;
    if (activeIndex >= games.length - 2) return games.length - VISIBLE_CAP;
    return activeIndex - HALF_WINDOW;
  }, [activeSlug, games, windowing]);

  const prevWindowStartRef = useRef(windowStart);
  useEffect(() => {
    prevWindowStartRef.current = windowStart;
  });

  /* ── IntersectionObserver for active-section tracking ── */
  useEffect(() => {
    const ratios = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const slug = entry.target.id.replace('game-', '');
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

    for (const game of games) {
      const el = document.getElementById(`game-${game.slug}`);
      if (el) observer.observe(el);
    }

    return () => observer.disconnect();
  }, [games]);

  /* ── Floaty parallax (delta) ──────────────────────────── */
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
  }, []);

  /* ── Render ───────────────────────────────────────────── */
  const visibleGames = games.slice(windowStart, windowStart + visibleCount);

  return (
    <Box
      ref={containerRef}
      sx={{
        position: 'fixed',
        left: 16,
        top: '50%',
        display: { xs: 'none', xl: 'flex' },
        zIndex: 1000,
      }}
    >
      <Stack spacing={1}>
        {visibleGames.map((game) => {
          const isActive = activeSlug === game.slug;
          const timing = breatheTimings.get(game.slug) ?? { dur: 5, delay: 0 };
          const pillCoverUrl = game.coverUrl ? withImageTier(game.coverUrl, 'tiny') : null;

          return (
            <Box
              key={game.slug}
              sx={windowing ? { animation: `${slideIn} 0.3s ease-out` } : undefined}
            >
              <Box
                onClick={() => {
                  document
                    .getElementById(`game-${game.slug}`)
                    ?.scrollIntoView({ behavior: 'smooth' });
                }}
                sx={{
                  position: 'relative',
                  overflow: 'hidden',
                  borderRadius: 9999,
                  width: 'auto',
                  minWidth: 120,
                  height: 28,
                  px: 1.5,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  p: 0,
                  transition: 'box-shadow 0.2s ease, filter 0.2s ease',
                  ...(!pillCoverUrl && { bgcolor: '#8b5cf6' }),
                  ...(isActive && {
                    boxShadow: '0 0 0 2px rgba(255,255,255,0.9)',
                  }),
                  '&:hover': {
                    filter: 'brightness(1.15)',
                  },
                  animation: `${breathePulse} ${timing.dur}s ease-in-out ${timing.delay}s infinite`,
                  ...(pillCoverUrl && {
                    '&::before': {
                      content: '""',
                      position: 'absolute',
                      inset: -4,
                      backgroundImage: `url(${pillCoverUrl})`,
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
                  }}
                >
                  {game.title}
                </Typography>
              </Box>
            </Box>
          );
        })}
      </Stack>
    </Box>
  );
}
