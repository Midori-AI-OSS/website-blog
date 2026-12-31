import { TestPageShell } from '@/components/test/TestPageShell';
import {
  fingerprintPostImages,
  getFingerprintedPlaceholderImageUrl,
} from '@/lib/content/imageFingerprint.server';
import { createTestPageMetadata } from '@/lib/content/test-page-metadata';
import { blogImageTokenTestPost } from '@/lib/content/test-posts';

import { PostPageClient } from '../../[slug]/PostPageClient';

export const dynamic = 'force-dynamic';

export const metadata = createTestPageMetadata(
  'Blog image-token test',
  'See SHA-256 fingerprinted Blog image tokens with portrait and landscape framing, progressive skeleton-to-full-res loading, and placeholder fallback.',
);

export default async function BlogImageTokensTestPage() {
  const [post, placeholderImageUrl] = await Promise.all([
    fingerprintPostImages(blogImageTokenTestPost),
    getFingerprintedPlaceholderImageUrl(),
  ]);

  return (
    <TestPageShell
      title="Blog image tokens"
      description="This page shows portrait and landscape Blog image tokens with SHA-256 fingerprints, server-cached progressive previews (tiny immutable, sm/md no-store) settling on the untouched full-resolution original, and the placeholder fallback for a missing image."
      indexHref="/blog/test"
      indexLabel="Blog"
    >
      <PostPageClient post={post} placeholderImageUrl={placeholderImageUrl} />
    </TestPageShell>
  );
}
