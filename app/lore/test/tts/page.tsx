import { TestPageShell } from '@/components/test/TestPageShell';
import {
  fingerprintPostImages,
  getFingerprintedPlaceholderImageUrl,
} from '@/lib/content/imageFingerprint.server';
import { createTestPageMetadata } from '@/lib/content/test-page-metadata';
import {
  loreTtsPrerecordedTestPost,
  loreTtsTestPost,
} from '@/lib/content/test-posts';

import { LorePostPageClient } from '../../[slug]/LorePostPageClient';

export const dynamic = 'force-dynamic';

export const metadata = createTestPageMetadata(
  'Lore text-to-speech test',
  'Compare the repository-backed Lore recording path with generated speech, dialogue, and fictional-language audio.',
);

export default async function LoreTtsTestPage() {
  const [recordedPost, generatedPost, placeholderImageUrl] = await Promise.all([
    fingerprintPostImages(loreTtsPrerecordedTestPost),
    fingerprintPostImages(loreTtsTestPost),
    getFingerprintedPlaceholderImageUrl(),
  ]);

  return (
    <TestPageShell
      title="Lore text-to-speech audio"
      description="The first example uses its valid repository-backed statement recordings and authored pause when a package is present; a missing or incomplete package uses generated speech. The second always exercises generated speech, dialogue, and fictional-language playback with the normal Lore controls and highlighting."
      indexHref="/lore/test"
      indexLabel="Lore"
    >
      <section aria-label="Repository-backed narration example">
        <h2>Repository-backed recording</h2>
        <LorePostPageClient post={recordedPost} placeholderImageUrl={placeholderImageUrl} />
      </section>
      <section aria-label="Generated narration example">
        <h2>Generated narration fallback</h2>
        <LorePostPageClient post={generatedPost} placeholderImageUrl={placeholderImageUrl} />
      </section>
    </TestPageShell>
  );
}

