import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadAllPosts } from '@/lib/blog/loader';
import { loadAllLorePosts } from '@/lib/lore/loader';
import {
  blogTtsPrerecordedTestPost,
  blogTtsTestPost,
  loreTtsPrerecordedTestPost,
  loreTtsTestPost,
} from '@/lib/content/test-posts';
import { deriveSpeechDocument, hashSpeechDocument } from '@/lib/tts/speechDocument';

const rawArgs = process.argv.slice(2);
const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
const type = args[0];
const slug = args[1];
const outputFlag = args.indexOf('--output');
const outputPath = outputFlag >= 0 ? args[outputFlag + 1] : undefined;

if ((type !== 'blog' && type !== 'lore') || !slug || (outputFlag >= 0 && !outputPath)) {
  process.stderr.write(
    'Usage: bun run narration:export -- <blog|lore> <post-slug> [--output path.json]\n',
  );
  process.exit(2);
}

const root = process.cwd();
const [blogPosts, lorePosts] = await Promise.all([
  loadAllPosts(join(root, 'blog/posts'), { includeScheduled: true }),
  loadAllLorePosts({ includeScheduled: true }, join(root, 'lore/posts')),
]);
const testPosts = [
  blogTtsPrerecordedTestPost,
  blogTtsTestPost,
  loreTtsPrerecordedTestPost,
  loreTtsTestPost,
];
const posts = type === 'blog' ? blogPosts : lorePosts;
const candidates = [
  ...posts,
  ...testPosts.filter((post) => post.filename.startsWith(`${type}-`)),
];
const post = candidates.find((candidate) => candidate.filename.replace(/\.md$/i, '') === slug);

if (!post) {
  process.stderr.write(`No ${type} post or TTS test fixture has slug "${slug}".\n`);
  process.exit(1);
}

const markdown = post.rawMarkdown || post.content;
const document = deriveSpeechDocument(markdown);
const result = {
  type,
  slug,
  content_hash: await hashSpeechDocument(document),
  document,
};
const json = `${JSON.stringify(result, null, 2)}\n`;
if (outputPath) await writeFile(outputPath, json, 'utf8');
else process.stdout.write(json);
