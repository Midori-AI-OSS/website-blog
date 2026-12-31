'use client';

import { keyframes } from '@emotion/react';
import { Box } from '@mui/joy';
import { useEffect, useRef, useState } from 'react';
import type { ImageDimensions } from '@/lib/blog/parser';
import { type ImageVariantTier, withImageTier } from '@/lib/content/imageUrl';

export const IMAGE_SKELETON_SHIMMER_KEYFRAMES = keyframes`
  0% { background-position: -200% 0; }
  100% { background-position: 200% 0; }
`;

export const PROGRESSIVE_PREVIEW_DELAY_MS = 40;
export const IMAGE_REVEAL_FALLBACK_MS = 400;
const COMPACT_SKELETON_HEIGHT_PX = 240;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function revealAfterDecode(img: HTMLImageElement, onReady: () => void): void {
  if (typeof img.decode === 'function') {
    img.decode().then(onReady, onReady);
    return;
  }
  onReady();
}

const RESET_MANAGED_IMG_SX = {
  '&&': {
    m: 0,
    my: 0,
    p: 0,
    border: 'none',
    background: 'none',
    animation: 'none',
    borderRadius: 0,
    boxShadow: 'none',
  },
} as const;

export const IMAGE_SKELETON_SX = {
  position: 'absolute',
  inset: 0,
  zIndex: 0,
  pointerEvents: 'none',
  backgroundColor: 'rgba(18, 14, 30, 0.92)',
  backgroundImage:
    'linear-gradient(100deg, rgba(18, 14, 30, 0) 20%, rgba(139, 92, 246, 0.16) 50%, rgba(18, 14, 30, 0) 80%)',
  backgroundSize: '200% 100%',
  animation: `${IMAGE_SKELETON_SHIMMER_KEYFRAMES} 1.8s ease-in-out infinite`,
  transition: 'opacity 300ms ease-out',
  '@media (prefers-reduced-motion: reduce)': {
    animation: 'none',
    transition: 'none',
  },
} as const;

function getPreferredMidTier(): ImageVariantTier {
  if (typeof window !== 'undefined' && window.innerWidth < 640) return 'sm';
  return 'md';
}

interface ProgressiveState {
  activeSrc: string;
  fallbackDepth: number;
  fullLoaded: boolean;
  fullRevealComplete: boolean;
  enableProgressive: boolean;
  tinyLoaded: boolean;
  midLoaded: boolean;
  midTier: ImageVariantTier;
  backdropLoaded: boolean;
  allFailed: boolean;
  measuredSize: ImageDimensions | null;
}

function createInitialState(src: string): ProgressiveState {
  return {
    activeSrc: src,
    fallbackDepth: 0,
    fullLoaded: false,
    fullRevealComplete: false,
    enableProgressive: false,
    tinyLoaded: false,
    midLoaded: false,
    midTier: 'md',
    backdropLoaded: false,
    allFailed: false,
    measuredSize: null,
  };
}

function useProgressiveImage(
  requestedSrc: string,
  gameCoverImage?: string,
  placeholderImageUrl?: string,
) {
  const [state, setState] = useState<ProgressiveState>(() => createInitialState(requestedSrc));
  const fullImgRef = useRef<HTMLImageElement | null>(null);
  const previousRequestedSrcRef = useRef(requestedSrc);
  const activeSrcRef = useRef(state.activeSrc);
  activeSrcRef.current = state.activeSrc;

  useEffect(() => {
    if (previousRequestedSrcRef.current === requestedSrc) return;
    previousRequestedSrcRef.current = requestedSrc;
    setState(createInitialState(requestedSrc));
  }, [requestedSrc]);

  const tinyUrl = withImageTier(state.activeSrc, 'tiny');
  const hasTiers = tinyUrl !== state.activeSrc;
  const midUrl = withImageTier(state.activeSrc, state.midTier);

  // Detect browser-cached full-res images immediately, otherwise start progressive previews after 40ms.
  useEffect(() => {
    const img = fullImgRef.current;
    if (img?.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setState((prev) => {
        if (prev.activeSrc !== state.activeSrc) return prev;
        return {
          ...prev,
          fullLoaded: true,
          fullRevealComplete: true,
          enableProgressive: false,
          measuredSize: { width: img.naturalWidth, height: img.naturalHeight },
        };
      });
      return;
    }

    if (state.fullLoaded || state.allFailed || !hasTiers) return;

    const preferredTier = getPreferredMidTier();
    const timer = window.setTimeout(() => {
      setState((prev) => {
        if (prev.activeSrc !== state.activeSrc || prev.fullLoaded || prev.allFailed) return prev;
        return { ...prev, enableProgressive: true, midTier: preferredTier };
      });
    }, PROGRESSIVE_PREVIEW_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [state.activeSrc, state.fullLoaded, state.allFailed, hasTiers]);

  // Safety timer so previews/skeleton always unmount even if transitionend doesn't fire.
  useEffect(() => {
    if (!state.fullLoaded || state.fullRevealComplete) return;
    const expectedSrc = state.activeSrc;
    const timer = window.setTimeout(() => {
      setState((prev) => {
        if (prev.activeSrc !== expectedSrc || prev.fullRevealComplete) return prev;
        return { ...prev, fullRevealComplete: true, enableProgressive: false };
      });
    }, IMAGE_REVEAL_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [state.activeSrc, state.fullLoaded, state.fullRevealComplete]);

  const handleFullLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    const expectedSrc = activeSrcRef.current;
    const measured =
      img.naturalWidth > 0 && img.naturalHeight > 0
        ? { width: img.naturalWidth, height: img.naturalHeight }
        : null;
    const reduced = prefersReducedMotion();

    revealAfterDecode(img, () => {
      setState((prev) => {
        if (prev.activeSrc !== expectedSrc) return prev;
        return {
          ...prev,
          fullLoaded: true,
          fullRevealComplete: reduced ? true : prev.fullRevealComplete,
          enableProgressive: reduced ? false : prev.enableProgressive,
          measuredSize: measured ?? prev.measuredSize,
        };
      });
    });
  };

  const handleFullTransitionEnd = (event: React.TransitionEvent<HTMLImageElement>) => {
    if (event.target !== event.currentTarget || event.propertyName !== 'opacity') return;
    setState((prev) => {
      if (!prev.fullLoaded || prev.fullRevealComplete) return prev;
      return { ...prev, fullRevealComplete: true, enableProgressive: false };
    });
  };

  const handleFullError = () => {
    setState((prev) => {
      if (prev.fallbackDepth === 0 && gameCoverImage && gameCoverImage !== prev.activeSrc) {
        return {
          ...createInitialState(gameCoverImage),
          fallbackDepth: 1,
        };
      }
      if (
        prev.fallbackDepth <= 1 &&
        placeholderImageUrl &&
        placeholderImageUrl !== prev.activeSrc
      ) {
        return {
          ...createInitialState(placeholderImageUrl),
          fallbackDepth: 2,
        };
      }
      return {
        ...prev,
        fallbackDepth: 2,
        enableProgressive: false,
        allFailed: true,
      };
    });
  };

  const handleTinyLoad = () => {
    setState((prev) => (prev.tinyLoaded ? prev : { ...prev, tinyLoaded: true }));
  };

  const handleMidLoad = () => {
    setState((prev) => (prev.midLoaded ? prev : { ...prev, midLoaded: true }));
  };

  const handleBackdropLoad = () => {
    setState((prev) => (prev.backdropLoaded ? prev : { ...prev, backdropLoaded: true }));
  };

  return {
    state,
    tinyUrl,
    midUrl,
    hasTiers,
    fullImgRef,
    handleFullLoad,
    handleFullTransitionEnd,
    handleFullError,
    handleTinyLoad,
    handleMidLoad,
    handleBackdropLoad,
  };
}

export interface PostTokenImageProps {
  src: string;
  alt: string;
  intrinsicSize?: ImageDimensions;
  gameCoverImage?: string;
  placeholderImageUrl?: string;
}

export function PostTokenImage({
  src,
  alt,
  intrinsicSize,
  gameCoverImage,
  placeholderImageUrl,
}: PostTokenImageProps) {
  const {
    state,
    tinyUrl,
    midUrl,
    hasTiers,
    fullImgRef,
    handleFullLoad,
    handleFullTransitionEnd,
    handleFullError,
    handleTinyLoad,
    handleMidLoad,
    handleBackdropLoad,
  } = useProgressiveImage(src, gameCoverImage, placeholderImageUrl);

  // Use intrinsic dimensions only for the original requested URL; fallbacks use measured dimensions.
  const knownSize = state.fallbackDepth === 0 ? intrinsicSize : undefined;
  const resolvedSize = state.measuredSize ?? knownSize;
  const validSize =
    resolvedSize && resolvedSize.width > 0 && resolvedSize.height > 0 ? resolvedSize : null;
  const hasAspectRatio = validSize !== null;
  const isPortrait = validSize ? validSize.height > validSize.width : false;
  const showSkeleton = !state.fullRevealComplete && !state.allFailed;
  const showProgressivePreviews =
    state.enableProgressive && hasTiers && !state.fullRevealComplete && !state.allFailed;
  const orientation = validSize ? (isPortrait ? 'portrait' : 'landscape') : 'unknown';

  const frameSx = {
    position: 'relative' as const,
    zIndex: 1,
    overflow: 'hidden',
    maxWidth: '100%',
    ...(validSize
      ? {
          flexShrink: 0,
          aspectRatio: `${validSize.width} / ${validSize.height}`,
          width: isPortrait
            ? {
                xs: `min(100%, calc(78vh * ${validSize.width / validSize.height}))`,
                sm: `min(100%, calc(85vh * ${validSize.width / validSize.height}))`,
              }
            : `min(100%, calc(85vh * ${validSize.width / validSize.height}))`,
          maxHeight: isPortrait ? { xs: '78vh', sm: '85vh' } : '85vh',
        }
      : {
          width: '100%',
          minHeight: state.fullLoaded || state.allFailed ? 0 : `${COMPACT_SKELETON_HEIGHT_PX}px`,
          maxHeight: '85vh',
          transition:
            'min-height 400ms cubic-bezier(0.22, 1, 0.36, 1), height 400ms cubic-bezier(0.22, 1, 0.36, 1)',
          '@media (prefers-reduced-motion: reduce)': {
            transition: 'none',
          },
        }),
  };

  return (
    <Box
      component="span"
      data-post-token-image="true"
      data-image-orientation={orientation}
      data-image-state={state.allFailed ? 'error' : state.fullLoaded ? 'loaded' : 'loading'}
      sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        overflow: 'hidden',
        width: '100%',
        p: 0,
        py: 0,
        my: 4,
        border: 'none',
        borderRadius: 0,
        bgcolor: isPortrait ? 'rgba(8, 6, 14, 0.9)' : 'transparent',
      }}
    >
      {isPortrait && !state.allFailed && (
        <>
          <Box
            component="img"
            data-post-image-layer="backdrop"
            src={tinyUrl}
            alt=""
            aria-hidden="true"
            loading="lazy"
            decoding="async"
            onLoad={handleBackdropLoad}
            sx={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              filter: 'blur(22px) brightness(0.5)',
              transform: 'scale(1.12)',
              zIndex: 0,
              pointerEvents: 'none',
              opacity: state.backdropLoaded ? 0.85 : 0,
              transition: 'opacity 350ms ease-out',
              '@media (prefers-reduced-motion: reduce)': {
                transition: 'none',
              },
              ...RESET_MANAGED_IMG_SX,
            }}
          />
          <Box
            component="span"
            aria-hidden="true"
            sx={{
              position: 'absolute',
              inset: 0,
              zIndex: 0,
              pointerEvents: 'none',
              background:
                'linear-gradient(to right, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0) 14%, rgba(0,0,0,0) 86%, rgba(0,0,0,0.45) 100%)',
            }}
          />
        </>
      )}

      <Box component="span" data-post-image-frame="true" sx={frameSx}>
        {showSkeleton && (
          <Box
            component="span"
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
              data-post-image-layer="preview"
              data-image-tier="tiny"
              src={tinyUrl}
              alt=""
              aria-hidden="true"
              decoding="async"
              onLoad={handleTinyLoad}
              sx={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                filter: 'blur(12px)',
                transform: 'scale(1.04)',
                zIndex: 1,
                pointerEvents: 'none',
                opacity: state.tinyLoaded ? 1 : 0,
                transition: 'opacity 250ms ease-out',
                '@media (prefers-reduced-motion: reduce)': {
                  transition: 'none',
                },
                ...RESET_MANAGED_IMG_SX,
              }}
            />
            <Box
              component="img"
              data-post-image-layer="preview"
              data-image-tier={state.midTier}
              src={midUrl}
              alt=""
              aria-hidden="true"
              decoding="async"
              onLoad={handleMidLoad}
              sx={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                zIndex: 2,
                pointerEvents: 'none',
                opacity: state.midLoaded ? 1 : 0,
                transition: 'opacity 300ms ease-out',
                '@media (prefers-reduced-motion: reduce)': {
                  transition: 'none',
                },
                ...RESET_MANAGED_IMG_SX,
              }}
            />
          </>
        )}

        <Box
          component="img"
          ref={fullImgRef}
          data-post-image-layer="foreground"
          src={state.allFailed ? undefined : state.activeSrc}
          alt={alt}
          loading="lazy"
          decoding="async"
          onLoad={handleFullLoad}
          onTransitionEnd={handleFullTransitionEnd}
          onError={handleFullError}
          sx={{
            position: hasAspectRatio ? 'absolute' : 'relative',
            inset: hasAspectRatio ? 0 : undefined,
            display: state.allFailed ? 'none' : 'block',
            width: '100%',
            height: hasAspectRatio ? '100%' : 'auto',
            maxHeight: hasAspectRatio ? undefined : '85vh',
            objectFit: hasAspectRatio ? 'cover' : 'contain',
            zIndex: 3,
            opacity: state.fullLoaded ? 1 : 0,
            transition: 'opacity 350ms ease-out',
            '@media (prefers-reduced-motion: reduce)': {
              transition: 'none',
            },
            ...RESET_MANAGED_IMG_SX,
          }}
        />
      </Box>
    </Box>
  );
}

export interface PostMarkdownImageProps {
  src: string;
  alt: string;
  title?: string;
  intrinsicSize?: ImageDimensions;
}

export function PostMarkdownImage({ src, alt, title, intrinsicSize }: PostMarkdownImageProps) {
  const {
    state,
    tinyUrl,
    midUrl,
    hasTiers,
    fullImgRef,
    handleFullLoad,
    handleFullTransitionEnd,
    handleFullError,
    handleTinyLoad,
    handleMidLoad,
  } = useProgressiveImage(src);

  const resolvedSize = state.measuredSize ?? intrinsicSize;
  const hasAspectRatio = Boolean(resolvedSize && resolvedSize.width > 0 && resolvedSize.height > 0);
  const showSkeleton = !state.fullRevealComplete && !state.allFailed;
  const showProgressivePreviews =
    state.enableProgressive && hasTiers && !state.fullRevealComplete && !state.allFailed;

  return (
    <Box
      component="span"
      data-post-markdown-image="true"
      data-image-state={state.allFailed ? 'error' : state.fullLoaded ? 'loaded' : 'loading'}
      sx={{
        display: 'block',
        position: 'relative',
        overflow: 'hidden',
        width: '100%',
        maxWidth: resolvedSize ? `${resolvedSize.width}px` : '100%',
        aspectRatio:
          hasAspectRatio && resolvedSize
            ? `${resolvedSize.width} / ${resolvedSize.height}`
            : undefined,
        minHeight:
          hasAspectRatio || state.fullLoaded || state.allFailed
            ? undefined
            : `${COMPACT_SKELETON_HEIGHT_PX}px`,
        my: 4,
        border: '1px solid',
        borderColor: 'rgba(255,255,255,0.1)',
        borderRadius: 0,
        transition: 'min-height 400ms cubic-bezier(0.22, 1, 0.36, 1)',
        '@media (prefers-reduced-motion: reduce)': {
          transition: 'none',
        },
      }}
    >
      {showSkeleton && (
        <Box
          component="span"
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
            data-post-image-layer="preview"
            data-image-tier="tiny"
            src={tinyUrl}
            alt=""
            aria-hidden="true"
            decoding="async"
            onLoad={handleTinyLoad}
            sx={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              filter: 'blur(12px)',
              transform: 'scale(1.04)',
              zIndex: 1,
              pointerEvents: 'none',
              opacity: state.tinyLoaded ? 1 : 0,
              transition: 'opacity 250ms ease-out',
              '@media (prefers-reduced-motion: reduce)': {
                transition: 'none',
              },
              ...RESET_MANAGED_IMG_SX,
            }}
          />
          <Box
            component="img"
            data-post-image-layer="preview"
            data-image-tier={state.midTier}
            src={midUrl}
            alt=""
            aria-hidden="true"
            decoding="async"
            onLoad={handleMidLoad}
            sx={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              zIndex: 2,
              pointerEvents: 'none',
              opacity: state.midLoaded ? 1 : 0,
              transition: 'opacity 300ms ease-out',
              '@media (prefers-reduced-motion: reduce)': {
                transition: 'none',
              },
              ...RESET_MANAGED_IMG_SX,
            }}
          />
        </>
      )}

      <Box
        component="img"
        ref={fullImgRef}
        data-post-image-layer="foreground"
        src={state.allFailed ? undefined : state.activeSrc}
        alt={alt}
        title={title}
        loading="lazy"
        decoding="async"
        onLoad={handleFullLoad}
        onTransitionEnd={handleFullTransitionEnd}
        onError={handleFullError}
        sx={{
          position: hasAspectRatio ? 'absolute' : 'relative',
          inset: hasAspectRatio ? 0 : undefined,
          display: state.allFailed ? 'none' : 'block',
          width: '100%',
          height: hasAspectRatio ? '100%' : 'auto',
          objectFit: hasAspectRatio ? 'cover' : 'contain',
          zIndex: 3,
          opacity: state.fullLoaded ? 1 : 0,
          transition: 'opacity 350ms ease-out',
          '@media (prefers-reduced-motion: reduce)': {
            transition: 'none',
          },
          ...RESET_MANAGED_IMG_SX,
        }}
      />
    </Box>
  );
}
