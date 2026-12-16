import { TestPageShell } from '@/components/test/TestPageShell';
import {
  fingerprintPostImages,
  getFingerprintedPlaceholderImageUrl,
} from '@/lib/content/imageFingerprint.server';
import { createTestPageMetadata } from '@/lib/content/test-page-metadata';
import {
  blogTtsPrerecordedTestPost,
  blogTtsTestPost,
} from '@/lib/content/test-posts';

import { PostPageClient } from '../../[slug]/PostPageClient';

export const dynamic = 'force-dynamic';

export const metadata = createTestPageMetadata(
  'Blog text-to-speech test',
  'Compare the repository-backed Blog recording path with generated speech, dialogue, and fictional-language audio.',
);

export default async function BlogTtsTestPage() {
  const [recordedPost, generatedPost, placeholderImageUrl] = await Promise.all([
    fingerprintPostImages(blogTtsPrerecordedTestPost),
    fingerprintPostImages(blogTtsTestPost),
    getFingerprintedPlaceholderImageUrl(),
  ]);

  return (
    <TestPageShell
      title="Blog text-to-speech audio"
      description="The first example uses its valid repository-backed statement recordings and authored pause when a package is present; a missing or incomplete package uses generated speech. The second always exercises generated speech, dialogue, and fictional-language playback with the normal Blog controls and highlighting."
      indexHref="/blog/test"
      indexLabel="Blog"
    >
      <section aria-label="Repository-backed narration example">
        <h2>Repository-backed recording</h2>
        <PostPageClient post={recordedPost} placeholderImageUrl={placeholderImageUrl} />
      </section>
      <section aria-label="Generated narration example">
        <h2>Generated narration fallback</h2>
        <PostPageClient post={generatedPost} placeholderImageUrl={placeholderImageUrl} />
      </section>
    </TestPageShell>
  );
}

