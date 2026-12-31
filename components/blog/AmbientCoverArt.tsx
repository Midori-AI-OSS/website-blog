'use client';

import { Box, Card } from '@mui/joy';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type ImageVariantTier, withImageTier } from '@/lib/content/imageUrl';
import {
  IMAGE_REVEAL_FALLBACK_MS,
  IMAGE_SKELETON_SX,
  PROGRESSIVE_PREVIEW_DELAY_MS,
  prefersReducedMotion,
  revealAfterDecode,
} from './PostTokenImage';
import { useNearViewport } from './useNearViewport';

export const AMBIENT_PULSE_KEYFRAMES = {
  '@keyframes ambient-pulse': {
    '0%': { transform: 'scale(1.1)', opacity: 0.8 },
    '50%': { transform: 'scale(1.14)', opacity: 0.6 },
    '100%': { transform: 'scale(1.1)', opacity: 0.8 },
  },
};

export interface AmbientCoverArtProps {
  coverImageUrl: string;
  alt: string;
  isScheduledPreview?: boolean;
  minHeight?: { xs?: string | number; sm?: string | number };
  children?: ReactNode;
  onAspectRatioChange?: (isLandscape: boolean) => void;
  onImageError?: (url: string) => void;
  deferArtwork?: boolean;
  intrinsicSize?: { width: number; height: number };
}

function getPreferredMidTier(): ImageVariantTier {
  if (typeof window !== 'undefined' && window.innerWidth < 640) return 'sm';
  return 'md';
}

export function AmbientCoverArt({
  coverImageUrl,
  alt,
  isScheduledPreview = false,
  minHeight,
  children,
  onAspectRatioChange,
  onImageError,
  deferArtwork = false,
  intrinsicSize,
}: AmbientCoverArtProps) {
  const { ref: artworkRef, shouldLoad: loadArtwork } =
    useNearViewport<HTMLDivElement>(deferArtwork);
  const [coverIsLandscape, setCoverIsLandscape] = useState<boolean | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const [fullRevealComplete, setFullRevealComplete] = useState(false);
  const [enableProgressive, setEnableProgressive] = useState(false);
  const [tinyLoaded, setTinyLoaded] = useState(false);
  const [midLoaded, setMidLoaded] = useState(false);
  const [midTier, setMidTier] = useState<ImageVariantTier>('md');
  const fullImgRef = useRef<HTMLImageElement | null>(null);
  const lastFailedUrlRef = useRef<string | null>(null);
  const previousCoverImageUrlRef = useRef(coverImageUrl);

  const tinyUrl = withImageTier(coverImageUrl, 'tiny');
  const hasTiers = tinyUrl !== coverImageUrl;
  const midUrl = withImageTier(coverImageUrl, midTier);

  useEffect(() => {
    if (previousCoverImageUrlRef.current === coverImageUrl) return;
    previousCoverImageUrlRef.current = coverImageUrl;
    lastFailedUrlRef.current = null;
    setCoverIsLandscape(null);
    setIsLoaded(false);
    setFullRevealComplete(false);
    setEnableProgressive(false);
    setTinyLoaded(false);
    setMidLoaded(false);
  }, [coverImageUrl]);

  useEffect(() => {
    if (!loadArtwork) return;

    const img = fullImgRef.current;
    if (img?.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const landscape = img.naturalWidth > img.naturalHeight;
      setCoverIsLandscape(landscape);
      setIsLoaded(true);
      setFullRevealComplete(true);
      setEnableProgressive(false);
      return;
    }

    if (isLoaded || !hasTiers) return;
    const preferredTier = getPreferredMidTier();
    const timer = window.setTimeout(() => {
      setMidTier(preferredTier);
      setEnableProgressive(true);
    }, PROGRESSIVE_PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loadArtwork, isLoaded, hasTiers]);

  useEffect(() => {
    if (!isLoaded || fullRevealComplete) return;
    const expectedUrl = coverImageUrl;
    const timer = window.setTimeout(() => {
      if (previousCoverImageUrlRef.current !== expectedUrl) return;
      setFullRevealComplete(true);
      setEnableProgressive(false);
    }, IMAGE_REVEAL_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [coverImageUrl, isLoaded, fullRevealComplete]);

  const handleImageError = () => {
    if (lastFailedUrlRef.current === coverImageUrl) return;
    lastFailedUrlRef.current = coverImageUrl;
    setEnableProgressive(false);
    onImageError?.(coverImageUrl);
  };

  const isLandscape = intrinsicSize
    ? intrinsicSize.width > intrinsicSize.height
    : coverIsLandscape === true;
  const showProgressivePreviews =
    loadArtwork && enableProgressive && hasTiers && !fullRevealComplete;

  const foreground = loadArtwork ? (
    <Box
      component="img"
      ref={fullImgRef}
      src={coverImageUrl}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={handleImageError}
      onTransitionEnd={(event) => {
        if (event.target !== event.currentTarget || event.propertyName !== 'opacity') return;
        if (!isLoaded || fullRevealComplete) return;
        setFullRevealComplete(true);
        setEnableProgressive(false);
      }}
      onLoad={(event) => {
        const img = event.currentTarget;
        const expectedUrl = coverImageUrl;
        const hasDims = img.naturalWidth > 0 && img.naturalHeight > 0;
        const landscape = hasDims ? img.naturalWidth > img.naturalHeight : null;
        const reduced = prefersReducedMotion();

        revealAfterDecode(img, () => {
          if (previousCoverImageUrlRef.current !== expectedUrl) return;
          setIsLoaded(true);
          if (reduced) {
            setFullRevealComplete(true);
            setEnableProgressive(false);
          }
          if (landscape !== null) {
            setCoverIsLandscape(landscape);
            onAspectRatioChange?.(landscape);
          }
        });
      }}
      sx={{
        position: intrinsicSize ? 'absolute' : 'relative',
        inset: intrinsicSize ? 0 : undefined,
        zIndex: 3,
        objectFit: 'contain',
        maxWidth: intrinsicSize
          ? undefined
          : { xs: isLandscape ? '84%' : '72%', sm: isLandscape ? '60%' : '35%' },
        height: intrinsicSize ? '100%' : 'auto',
        maxHeight: intrinsicSize ? undefined : { xs: '22%', sm: '15%' },
        width: intrinsicSize ? '100%' : 'auto',
        display: 'block',
        opacity: isLoaded ? 1 : 0,
        transition: 'opacity 350ms ease-out',
        filter: isScheduledPreview ? 'blur(18px) saturate(0.72) brightness(0.7)' : 'none',
        transform: isScheduledPreview ? 'scale(1.08)' : 'none',
        '@media (prefers-reduced-motion: reduce)': {
          transition: 'none',
        },
      }}
    />
  ) : null;

  return (
    <Card
      ref={artworkRef}
      variant="plain"
      sx={{
        p: 0,
        borderRadius: 0,
        border: 'none',
        bgcolor: 'black',
        overflow: 'hidden',
        minHeight: {
          xs: minHeight?.xs ?? '220px',
          sm: minHeight?.sm ?? '300px',
        },
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        '--Card-padding': '0px',
        '&:hover, &:focus-within': {
          bgcolor: 'black',
          borderColor: 'transparent',
          boxShadow: 'none',
          outline: 'none',
        },
      }}
    >
      <Box
        sx={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 10,
          boxShadow: 'inset 0 0 60px 30px #000',
          pointerEvents: 'none',
        }}
      />

      {loadArtwork && (
        <Box
          component="img"
          src={tinyUrl}
          alt=""
          onError={handleImageError}
          sx={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            filter: isScheduledPreview
              ? 'blur(34px) brightness(0.45)'
              : 'blur(20px) brightness(0.6)',
            transform: 'scale(1.1)',
            zIndex: 0,
            opacity: 0.8,
            animation: 'ambient-pulse 10s ease-in-out infinite',
          }}
        />
      )}

      {intrinsicSize ? (
        <Box
          data-cover-frame
          sx={{
            position: 'relative',
            flexShrink: 0,
            overflow: 'hidden',
            width: {
              xs: `min(${intrinsicSize.width}px, ${isLandscape ? '84%' : '72%'})`,
              sm: `min(${intrinsicSize.width}px, ${isLandscape ? '60%' : '35%'})`,
            },
            aspectRatio: `${intrinsicSize.width} / ${intrinsicSize.height}`,
          }}
        >
          {!fullRevealComplete && (
            <Box
              data-image-skeleton="true"
              aria-hidden="true"
              sx={{
                ...IMAGE_SKELETON_SX,
                opacity: 1,
              }}
            />
          )}
          {showProgressivePreviews && (
            <>
              <Box
                component="img"
                data-cover-preview="tiny"
                src={tinyUrl}
                alt=""
                aria-hidden="true"
                decoding="async"
                onLoad={() => setTinyLoaded(true)}
                sx={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  filter: isScheduledPreview
                    ? 'blur(24px) saturate(0.72) brightness(0.7)'
                    : 'blur(12px)',
                  transform: 'scale(1.04)',
                  zIndex: 1,
                  pointerEvents: 'none',
                  opacity: tinyLoaded ? 1 : 0,
                  transition: 'opacity 250ms ease-out',
                  '@media (prefers-reduced-motion: reduce)': {
                    transition: 'none',
                  },
                }}
              />
              <Box
                component="img"
                data-cover-preview={midTier}
                src={midUrl}
                alt=""
                aria-hidden="true"
                decoding="async"
                onLoad={() => setMidLoaded(true)}
                sx={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  filter: isScheduledPreview ? 'blur(18px) saturate(0.72) brightness(0.7)' : 'none',
                  transform: isScheduledPreview ? 'scale(1.08)' : 'none',
                  zIndex: 2,
                  pointerEvents: 'none',
                  opacity: midLoaded ? 1 : 0,
                  transition: 'opacity 300ms ease-out',
                  '@media (prefers-reduced-motion: reduce)': {
                    transition: 'none',
                  },
                }}
              />
            </>
          )}
          {foreground}
        </Box>
      ) : (
        foreground
      )}

      {children}
    </Card>
  );
}
