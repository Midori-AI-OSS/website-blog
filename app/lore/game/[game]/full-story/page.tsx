import { Box } from '@mui/joy';
import { notFound, redirect } from 'next/navigation';
import {
  fingerprintPosts,
  getFingerprintedPlaceholderImageUrl,
} from '@/lib/content/imageFingerprint.server';
import {
  getLorePostSlug,
  getLorePovPosts,
  loadLoreGameGroups,
  sortLorePosts,
} from '@/lib/lore/loader';
import { FullStoryClient } from './FullStoryClient';
import { LoreBackButton } from './LoreBackButton';

export const dynamic = 'force-dynamic';

export default async function LoreGameFullStoryPage({
  params,
}: {
  params: Promise<{ game: string }>;
}) {
  const { game } = await params;
  const gameGroups = await loadLoreGameGroups();
  const group = gameGroups.find((candidate) => candidate.game.slug === game);

  if (!group) {
    notFound();
  }

  if (!group.game.povsEnabled) {
    const newest = sortLorePosts(group.posts, 'story_order_desc')[0];
    if (newest) {
      redirect(`/lore/${getLorePostSlug(newest)}`);
    }
    notFound();
  }

  const povPosts = getLorePovPosts(group.posts, group.game.slug, group.game.fullStoryPov);
  const sourceStoryPosts =
    povPosts.length > 0 ? povPosts : sortLorePosts(group.posts, 'story_order_asc');
  const [storyPosts, placeholderImageUrl] = await Promise.all([
    fingerprintPosts(sourceStoryPosts, { imageFallbackSource: group.game.coverImage }),
    getFingerprintedPlaceholderImageUrl(),
  ]);

  return (
    <Box
      component="article"
      sx={{
        width: '100%',
        maxWidth: { xs: '100%', sm: '100%', md: '90%', lg: '80%' },
        mx: 'auto',
        px: { xs: 0, sm: 4 },
        py: { xs: 2.5, sm: 6 },
      }}
    >
      <LoreBackButton />

      <FullStoryClient posts={storyPosts} placeholderImageUrl={placeholderImageUrl} />
    </Box>
  );
}
