import { TestPageShell } from '@/components/test/TestPageShell';
import {
  fingerprintPostImages,
  fingerprintSpeciesCareCards,
  getFingerprintedPlaceholderImageUrl,
} from '@/lib/content/imageFingerprint.server';
import { createTestPageMetadata } from '@/lib/content/test-page-metadata';
import { loreTokenTestPost } from '@/lib/content/test-posts';
import { loadSpeciesCareCardsForMarkdown } from '@/lib/species-care/loader';

import { LorePostPageClient } from '../../[slug]/LorePostPageClient';

export const dynamic = 'force-dynamic';

export const metadata = createTestPageMetadata(
  'Lore token test',
  'View fingerprinted Lore and shared owner-folder images, the missing-image cover fallback, and species care cards inside a story.',
);

export default async function LoreTokensTestPage() {
  const [post, loadedSpeciesCareCards, placeholderImageUrl] = await Promise.all([
    fingerprintPostImages(loreTokenTestPost),
    loadSpeciesCareCardsForMarkdown(loreTokenTestPost.content),
    getFingerprintedPlaceholderImageUrl(),
  ]);
  const speciesCareCards = await fingerprintSpeciesCareCards(loadedSpeciesCareCards);

  return (
    <TestPageShell
      title="Lore image and species card tokens"
      description="This page demonstrates SHA-256 fingerprinted Lore and shared-folder images with immutable one-year caching, the fingerprinted story-cover fallback for a missing image, and species card embeds."
      indexHref="/lore/test"
      indexLabel="Lore"
    >
      <LorePostPageClient
        post={post}
        speciesCareCards={speciesCareCards}
        placeholderImageUrl={placeholderImageUrl}
      />
    </TestPageShell>
  );
}
