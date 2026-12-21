import { join } from 'node:path';
import { loadAllPosts } from '@/lib/blog/loader';
import {
  blogTtsPrerecordedTestPost,
  blogTtsTestPost,
  loreTtsPrerecordedTestPost,
  loreTtsTestPost,
} from '@/lib/content/test-posts';
import { loadAllLorePosts } from '@/lib/lore/loader';
import { deriveSpeechDocument, hashSpeechDocument } from '@/lib/tts/speechDocument';

interface NarrationDocumentRecord {
  type: 'blog' | 'lore';
  slug: string;
  content_hash: string;
  document: ReturnType<typeof deriveSpeechDocument>;
}

async function makeRecord(
  type: NarrationDocumentRecord['type'],
  filename: string,
  markdown: string,
): Promise<NarrationDocumentRecord> {
  const document = deriveSpeechDocument(markdown);
  return {
    type,
    slug: filename.replace(/\.md$/i, ''),
    content_hash: await hashSpeechDocument(document),
    document,
  };
}

const root = process.cwd();
const [blogPosts, lorePosts] = await Promise.all([
  loadAllPosts(join(root, 'blog/posts'), { includeScheduled: true }),
  loadAllLorePosts({ includeScheduled: true }, join(root, 'lore/posts')),
]);

const records = await Promise.all([
  ...blogPosts.map((post) => makeRecord('blog', post.filename, post.rawMarkdown || post.content)),
  ...lorePosts.map((post) => makeRecord('lore', post.filename, post.rawMarkdown || post.content)),
  makeRecord(
    'blog',
    blogTtsTestPost.filename,
    blogTtsTestPost.rawMarkdown || blogTtsTestPost.content,
  ),
  makeRecord(
    'blog',
    blogTtsPrerecordedTestPost.filename,
    blogTtsPrerecordedTestPost.rawMarkdown || blogTtsPrerecordedTestPost.content,
  ),
  makeRecord(
    'lore',
    loreTtsTestPost.filename,
    loreTtsTestPost.rawMarkdown || loreTtsTestPost.content,
  ),
  makeRecord(
    'lore',
    loreTtsPrerecordedTestPost.filename,
    loreTtsPrerecordedTestPost.rawMarkdown || loreTtsPrerecordedTestPost.content,
  ),
]);

const child = Bun.spawn(
  ['uv', 'run', '--project', 'tts/narration-tools', 'python', 'tts/validate_narration.py'],
  {
    env: {
      ...process.env,
      UV_PROJECT_ENVIRONMENT: '/tmp/website-blog-prerecorded-narration-venv',
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  },
);
child.stdin.write(JSON.stringify(records));
child.stdin.end();

const [stdout, stderr, exitCode] = await Promise.all([
  new Response(child.stdout).text(),
  new Response(child.stderr).text(),
  child.exited,
]);
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
process.exitCode = exitCode;
