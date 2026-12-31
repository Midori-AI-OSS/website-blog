'use client';

import Box from '@mui/joy/Box';
import Button from '@mui/joy/Button';
import Card from '@mui/joy/Card';
import CardContent from '@mui/joy/CardContent';
import Chip from '@mui/joy/Chip';
import Stack from '@mui/joy/Stack';
import Tooltip from '@mui/joy/Tooltip';
import Typography from '@mui/joy/Typography';
import { ArrowRight, Calendar, Tag, User } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';
import { shouldInsertSpaceBetweenTitleSegments } from '@/lib/blog/titleSegments';
import { resolvePostCoverImageUrl, withImageTier } from '@/lib/content/imageUrl';
import {
  DEFAULT_ART_PALETTE,
  type ExtractedPalette,
  extractPaletteFromImage,
  hexToRgb,
} from '@/lib/theme/artPalette';
import { toDarkMediumBackdropPalette } from '@/lib/theme/dynamicBackdrop';
import type { ParsedPost } from '../../lib/blog/parser';
import { prefersReducedMotion, revealAfterDecode } from './PostTokenImage';
import { useNearViewport } from './useNearViewport';

const WEAVE_BLUE = '#bae6fd';

export type BlogCardProps = {
  post: ParsedPost;
  postType?: 'blog' | 'lore';
  onClick?: () => void;
  href?: string;
  variant?: 'plain' | 'outlined' | 'soft' | 'solid';
  color?: 'primary' | 'neutral' | 'danger' | 'success' | 'warning';
  hideDate?: boolean;
  secondaryCtaLabel?: string;
  secondaryCtaHref?: string;
  secondaryCtaOnClick?: () => void;
  secondaryCtaTooltip?: string;
  secondaryCtaAriaLabel?: string;
  placeholderImageUrl?: string;
  deferArtwork?: boolean;
};

function toRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

export const BlogCard = React.memo(
  ({
    post,
    postType = 'blog',
    onClick,
    href,
    variant = 'outlined',
    color = 'neutral',
    hideDate = false,
    secondaryCtaLabel,
    secondaryCtaHref,
    secondaryCtaOnClick,
    secondaryCtaTooltip,
    secondaryCtaAriaLabel,
    placeholderImageUrl = '',
    deferArtwork = false,
  }: BlogCardProps) => {
    const { ref: artworkRef, shouldLoad: loadArtwork } =
      useNearViewport<HTMLDivElement>(deferArtwork);
    const { metadata, filename } = post;
    const isThinkingLoreCard = postType === 'lore' && metadata.hasThinkingTitle;
    const resolvedDecorativeImageUrl = React.useMemo(
      () => resolvePostCoverImageUrl(metadata.cover_image, placeholderImageUrl),
      [metadata.cover_image, placeholderImageUrl],
    );
    const [decorativeImageUrl, setDecorativeImageUrl] = React.useState(resolvedDecorativeImageUrl);
    const [paletteLoaded, setPaletteLoaded] = React.useState(false);
    const [tinyReady, setTinyReady] = React.useState(false);
    const [smLoaded, setSmLoaded] = React.useState(false);
    const [smRevealComplete, setSmRevealComplete] = React.useState(false);
    const [palette, setPalette] = React.useState<ExtractedPalette>(DEFAULT_ART_PALETTE);
    const activeDecorativeUrlRef = React.useRef(decorativeImageUrl);
    activeDecorativeUrlRef.current = decorativeImageUrl;
    const tinyArtworkUrl = React.useMemo(
      () => (decorativeImageUrl ? withImageTier(decorativeImageUrl, 'tiny') : ''),
      [decorativeImageUrl],
    );
    const smArtworkUrl = React.useMemo(
      () => (decorativeImageUrl ? withImageTier(decorativeImageUrl, 'sm') : ''),
      [decorativeImageUrl],
    );
    const hasTiers = Boolean(decorativeImageUrl && tinyArtworkUrl !== decorativeImageUrl);

    // Extract date from filename if not in metadata (YYYY-MM-DD format)
    const dateFromFilename = filename.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    const displayDate = metadata.date || dateFromFilename || new Date().toISOString().split('T')[0];

    React.useEffect(() => {
      setDecorativeImageUrl(resolvedDecorativeImageUrl);
    }, [resolvedDecorativeImageUrl]);

    // Step 1: Fetch tiny (~2 KB) FIRST so card color tint & wipe appear before sm (~25 KB).
    React.useEffect(() => {
      setPaletteLoaded(false);
      setTinyReady(false);
      setSmLoaded(false);
      setSmRevealComplete(false);

      if (!loadArtwork || !decorativeImageUrl) {
        return;
      }

      let active = true;

      const syncPalette = async () => {
        const extracted = await extractPaletteFromImage(decorativeImageUrl, {
          fallback: DEFAULT_ART_PALETTE,
        });
        if (!active) return;
        setPalette(extracted);
        setPaletteLoaded(true);
        setTinyReady(true);
      };

      void syncPalette();

      return () => {
        active = false;
      };
    }, [decorativeImageUrl, loadArtwork]);

    // Step 2: Load sm artwork after tiny resolves (or immediately for non-tiered external URLs).
    React.useEffect(() => {
      if (!loadArtwork || !smArtworkUrl || (hasTiers && !tinyReady)) {
        return;
      }

      let active = true;
      const expectedUrl = decorativeImageUrl;
      const image = new Image();
      image.onload = () => {
        if (!active) return;
        const reduced = prefersReducedMotion();
        revealAfterDecode(image, () => {
          if (!active || activeDecorativeUrlRef.current !== expectedUrl) return;
          setSmLoaded(true);
          if (reduced) setSmRevealComplete(true);
        });
      };
      image.onerror = () => {
        if (!active) return;
        if (decorativeImageUrl !== placeholderImageUrl) {
          setDecorativeImageUrl(placeholderImageUrl);
        }
      };
      image.src = smArtworkUrl;

      return () => {
        active = false;
      };
    }, [decorativeImageUrl, smArtworkUrl, hasTiers, tinyReady, placeholderImageUrl, loadArtwork]);

    // Safety timer so tiny preview always unmounts even if transitionend does not fire.
    React.useEffect(() => {
      if (!smLoaded || smRevealComplete) return;
      const timer = window.setTimeout(() => {
        setSmRevealComplete(true);
      }, 350);
      return () => window.clearTimeout(timer);
    }, [smLoaded, smRevealComplete]);

    const tintStyles = React.useMemo(() => {
      if (!decorativeImageUrl) return null;

      const darkPalette = toDarkMediumBackdropPalette(palette);
      const borderColor = toRgba(darkPalette.secondary, 0.55);
      const hoverBorderColor = toRgba(palette.primary, 0.76);
      const backgroundGradient = `linear-gradient(120deg, rgba(4, 5, 9, 0.94) 0%, ${toRgba(darkPalette.primary, 0.36)} 42%, rgba(4, 5, 9, 0.9) 100%)`;
      const decorativeOverlay = `linear-gradient(to right, rgba(4, 5, 9, 0.97) 0%, ${toRgba(darkPalette.secondary, 0.72)} 30%, rgba(4, 5, 9, 0.06) 74%)`;

      return {
        borderColor,
        hoverBorderColor,
        backgroundGradient,
        decorativeOverlay,
      };
    }, [decorativeImageUrl, palette]);
    const thinkingTitleGradient = React.useMemo(
      () =>
        `linear-gradient(110deg, ${palette.primary} 0%, ${toRgba(WEAVE_BLUE, 0.92)} 34%, rgba(255,255,255,0.96) 52%, ${palette.primary} 72%, ${WEAVE_BLUE} 100%)`,
      [palette.primary],
    );
    const renderedSegmentedTitle = React.useMemo(() => {
      if (!isThinkingLoreCard || !metadata.titleSegments) {
        return null;
      }

      let segmentOffset = 0;
      let previousSegmentText: string | null = null;

      return metadata.titleSegments.map((segment) => {
        const needsLeadingSpace = shouldInsertSpaceBetweenTitleSegments(
          previousSegmentText,
          segment.text,
        );
        const segmentKey = `${segment.isThinking ? 'thinking' : 'plain'}-${segmentOffset}-${segment.text}`;
        segmentOffset += segment.text.length + (needsLeadingSpace ? 1 : 0);
        previousSegmentText = segment.text;

        if (segment.isThinking) {
          return (
            <Box
              component="span"
              key={segmentKey}
              data-thinking-card-title="true"
              sx={{
                display: 'inline',
                background: thinkingTitleGradient,
                backgroundSize: '200% 100%',
                backgroundPosition: '0% 50%',
                WebkitBackgroundClip: 'text',
                backgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                transition: 'background-position 0.9s ease',
              }}
            >
              {needsLeadingSpace ? ' ' : ''}
              {segment.text}
            </Box>
          );
        }

        return (
          <Box component="span" key={segmentKey}>
            {needsLeadingSpace ? ' ' : ''}
            {segment.text}
          </Box>
        );
      });
    }, [isThinkingLoreCard, metadata.titleSegments, thinkingTitleGradient]);

    const handleKeyDown = (event: React.KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (onClick) {
          onClick();
        }
      }
    };

    const hasSecondaryCta = Boolean(secondaryCtaLabel && (secondaryCtaHref || secondaryCtaOnClick));

    const ctaSx = {
      minHeight: 44,
      px: 1.75,
      mt: 1.5,
      borderRadius: 0,
      textTransform: 'none',
      fontWeight: 700,
      letterSpacing: '0.01em',
      alignSelf: 'flex-start',
      transition: 'transform 0.2s ease, box-shadow 0.2s ease, background-color 0.2s ease',
      '&:hover': {
        transform: 'translateY(-1px)',
        boxShadow: 'sm',
      },
      '&:focus-visible': {
        outline: '2px solid',
        outlineColor: 'primary.500',
        outlineOffset: '2px',
      },
    } as const;

    const ctaButton = !hasSecondaryCta ? null : secondaryCtaHref ? (
      <Button
        size="sm"
        variant="soft"
        color="primary"
        component={Link}
        href={secondaryCtaHref}
        onClick={(event) => {
          event.stopPropagation();
          if (secondaryCtaOnClick) secondaryCtaOnClick();
        }}
        aria-label={secondaryCtaAriaLabel ?? secondaryCtaLabel}
        sx={ctaSx}
      >
        {secondaryCtaLabel}
      </Button>
    ) : (
      <Button
        size="sm"
        variant="soft"
        color="primary"
        onClick={(event) => {
          event.stopPropagation();
          if (secondaryCtaOnClick) secondaryCtaOnClick();
        }}
        aria-label={secondaryCtaAriaLabel ?? secondaryCtaLabel}
        sx={ctaSx}
      >
        {secondaryCtaLabel}
      </Button>
    );

    const secondaryCta =
      ctaButton && secondaryCtaTooltip ? (
        <Tooltip
          arrow
          placement="top"
          variant="soft"
          title={secondaryCtaTooltip}
          enterTouchDelay={0}
        >
          {ctaButton}
        </Tooltip>
      ) : (
        ctaButton
      );

    // When href is provided, wrap the entire card in a Link
    const cardContent = (
      <Card
        ref={artworkRef}
        role="article"
        variant={variant}
        color={color}
        onClick={onClick}
        onKeyDown={!href ? handleKeyDown : undefined}
        tabIndex={!href ? 0 : undefined}
        aria-label={`Read ${postType} post: ${metadata.title}`}
        sx={{
          position: 'relative',
          gap: 2,
          transition: 'all 0.2s, border-color 450ms ease-out',
          cursor: 'pointer',
          bgcolor: decorativeImageUrl ? 'rgba(4, 5, 9, 0.94)' : 'background.surface',
          borderColor: tintStyles?.borderColor ?? 'rgba(255,255,255,0.08)',
          p: 2,
          overflow: 'hidden',
          '&:hover': {
            boxShadow: 'lg',
            borderColor: tintStyles?.hoverBorderColor ?? 'primary.500',
            transform: 'translateY(-2px)',
          },
          '&:focus-visible': {
            outline: '2px solid',
            outlineColor: tintStyles?.hoverBorderColor ?? 'primary.500',
          },
          ...(isThinkingLoreCard && {
            '&:hover [data-thinking-card-title="true"], &:focus-visible [data-thinking-card-title="true"], &:focus-within [data-thinking-card-title="true"]':
              {
                backgroundPosition: '100% 50%',
              },
            '@media (prefers-reduced-motion: reduce)': {
              '& [data-thinking-card-title="true"]': {
                transition: 'none',
              },
              '&:hover [data-thinking-card-title="true"], &:focus-visible [data-thinking-card-title="true"], &:focus-within [data-thinking-card-title="true"]':
                {
                  backgroundPosition: '0% 50%',
                },
            },
          }),
        }}
      >
        {loadArtwork && decorativeImageUrl && tintStyles && (
          <Box
            component="span"
            aria-hidden
            data-card-tint-wipe={paletteLoaded ? 'revealed' : 'pending'}
            sx={{
              position: 'absolute',
              inset: 0,
              zIndex: 0,
              pointerEvents: 'none',
              backgroundImage: tintStyles.backgroundGradient,
              clipPath: paletteLoaded ? 'inset(0 0% 0 0)' : 'inset(0 100% 0 0)',
              transition: 'clip-path 550ms cubic-bezier(0.22, 1, 0.36, 1)',
              '@media (prefers-reduced-motion: reduce)': {
                clipPath: 'inset(0 0% 0 0)',
                transition: 'none',
              },
            }}
          />
        )}
        {loadArtwork && decorativeImageUrl && (
          <Box
            aria-hidden
            data-card-artwork="true"
            sx={{
              position: 'absolute',
              top: 0,
              right: { xs: 0, sm: 0 },
              bottom: 0,
              left: { xs: 0, sm: 'auto' },
              width: { xs: '100%', sm: '45%', md: '45%' },
              pointerEvents: 'none',
              transform: { xs: 'scale(0.97)', sm: 'scale(0.96)' },
              transformOrigin: { xs: 'center center', sm: 'center right' },
              clipPath: { xs: 'none', sm: 'polygon(20% 0, 100% 0, 100% 100%, 35% 100%)' },
              '&::after': {
                content: '""',
                position: 'absolute',
                inset: 0,
                zIndex: 2,
                background:
                  tintStyles?.decorativeOverlay ??
                  'linear-gradient(to right, rgba(19, 10, 30, 0.98) 0%, rgba(19, 10, 30, 0.65) 28%, rgba(19, 10, 30, 0) 72%)',
              },
            }}
          >
            {hasTiers && tinyReady && !smRevealComplete && (
              <Box
                component="span"
                data-card-artwork-layer="tiny"
                sx={{
                  position: 'absolute',
                  inset: 0,
                  zIndex: 0,
                  backgroundImage: `url(${tinyArtworkUrl})`,
                  backgroundRepeat: 'no-repeat',
                  backgroundSize: 'cover',
                  backgroundPosition: { xs: 'center 18%', sm: 'right 22%' },
                  opacity: { xs: 0.48, sm: 0.38 },
                  filter: 'blur(6px) saturate(1.08) contrast(1.06)',
                  transition: 'opacity 250ms ease-out',
                  '@media (prefers-reduced-motion: reduce)': {
                    transition: 'none',
                  },
                }}
              />
            )}
            <Box
              component="span"
              data-card-artwork-layer="sm"
              onTransitionEnd={(event) => {
                if (event.target !== event.currentTarget || event.propertyName !== 'opacity') {
                  return;
                }
                if (smLoaded && !smRevealComplete) setSmRevealComplete(true);
              }}
              sx={{
                position: 'absolute',
                inset: 0,
                zIndex: 1,
                backgroundImage: `url(${smArtworkUrl})`,
                backgroundRepeat: 'no-repeat',
                backgroundSize: 'cover',
                backgroundPosition: { xs: 'center 18%', sm: 'right 22%' },
                opacity: !hasTiers || smLoaded ? { xs: 0.52, sm: 0.42 } : 0,
                filter: 'blur(1.6px) saturate(1.08) contrast(1.06)',
                transition: 'opacity 300ms ease-out',
                '@media (prefers-reduced-motion: reduce)': {
                  transition: 'none',
                },
              }}
            />
          </Box>
        )}
        <CardContent
          sx={{
            position: 'relative',
            zIndex: 1,
          }}
        >
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            justifyContent="space-between"
            alignItems={{ xs: 'flex-start', sm: 'center' }}
            spacing={{ xs: 1.5, sm: 2 }}
          >
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                alignItems={{ xs: 'flex-start', sm: 'center' }}
                spacing={{ xs: 0.75, sm: 2 }}
                sx={{ mb: 0.5 }}
              >
                <Typography
                  level="title-md"
                  data-thinking-card-title={
                    isThinkingLoreCard && !metadata.titleSegments ? 'true' : undefined
                  }
                  sx={{
                    color:
                      isThinkingLoreCard && !metadata.titleSegments
                        ? palette.primary
                        : 'text.primary',
                    fontWeight: 600,
                    lineHeight: 1.2,
                    ...(isThinkingLoreCard &&
                      !metadata.titleSegments && {
                        background: thinkingTitleGradient,
                        backgroundSize: '200% 100%',
                        backgroundPosition: '0% 50%',
                        WebkitBackgroundClip: 'text',
                        backgroundClip: 'text',
                        WebkitTextFillColor: 'transparent',
                        transition: 'background-position 0.9s ease',
                      }),
                  }}
                >
                  {renderedSegmentedTitle ?? metadata.title}
                </Typography>
                {metadata.tags && metadata.tags.length > 0 && (
                  <Chip
                    variant="soft"
                    color="primary"
                    size="sm"
                    startDecorator={<Tag size={12} />}
                    sx={{ height: 20 }}
                  >
                    {metadata.tags[0]}
                  </Chip>
                )}
              </Stack>

              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={{ xs: 1, sm: 3 }}
                alignItems={{ xs: 'flex-start', sm: 'center' }}
                sx={{ color: 'text.secondary' }}
              >
                {!hideDate && (
                  <Stack direction="row" spacing={0.5} alignItems="center">
                    <Calendar size={14} />
                    <Typography level="body-xs" textColor="inherit">
                      {displayDate}
                    </Typography>
                  </Stack>
                )}

                {metadata.author && (
                  <Stack direction="row" spacing={0.5} alignItems="center">
                    <User size={14} />
                    <Typography level="body-xs" textColor="inherit">
                      {metadata.author}
                    </Typography>
                  </Stack>
                )}

                <Typography
                  level="body-xs"
                  textColor="text.tertiary"
                  sx={{
                    display: { xs: 'none', md: 'block' },
                    maxWidth: '500px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {metadata.summary}
                </Typography>
              </Stack>

              {secondaryCta}
            </Box>

            <Box sx={{ color: 'text.tertiary', display: { xs: 'none', sm: 'block' } }}>
              <ArrowRight size={18} />
            </Box>
          </Stack>
        </CardContent>
      </Card>
    );

    // If href is provided, wrap in Next.js Link
    if (href) {
      return (
        <Link href={href} passHref legacyBehavior>
          {/* biome-ignore lint/a11y/useValidAnchor: href provided by next/link parent */}
          <a style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}>
            {cardContent}
          </a>
        </Link>
      );
    }

    return cardContent;
  },
);

BlogCard.displayName = 'BlogCard';
