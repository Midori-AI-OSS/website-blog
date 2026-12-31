/**
 * Markdown Parser Utility
 * Parses blog posts with front matter metadata and markdown content
 */

import matter from 'gray-matter';
import { joinTitleSegments } from './titleSegments';

/**
 * Post metadata structure extracted from front matter
 */
export interface TitleSegment {
  text: string;
  isThinking: boolean;
}

export interface PostMetadata {
  title: string;
  hasThinkingTitle?: boolean;
  titleSegments?: TitleSegment[];
  summary?: string;
  tags?: string[];
  cover_image?: string;
  date?: string;
  author?: string;
  game?: string;
  story_order?: number;
  display_weight?: number;
  episode_label?: string;
  password?: string;
  password_hint?: string;
  povs_enabled?: boolean;
  full_story_pov?: string;
  full_story_tooltip?: string;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

/**
 * Parsed post data structure
 */
export interface ParsedPost {
  metadata: PostMetadata;
  content: string; // Raw markdown content (to be rendered by react-markdown)
  rawMarkdown: string; // Same as content (kept for compatibility)
  filename: string;
  coverDimensions?: ImageDimensions;
  imageDimensions?: Record<string, ImageDimensions>;
}

/**
 * Configuration for gray-matter parser
 * Default delimiter is '---', can be customized to '+++'
 */
const _PARSER_CONFIG = {
  delimiters: '---' as const, // Change to '+++' if needed
};

/**
 * Extract title from filename (YYYY-MM-DD.md format)
 * @param filename - The markdown filename
 * @returns Formatted title string
 */
function extractTitleFromFilename(filename: string): string {
  // Extract date from YYYY-MM-DD.md format
  const match = filename.match(/(\d{4}-\d{2}-\d{2})/);
  if (match) {
    return `Post from ${match[1]}`;
  }

  // If no date pattern, use filename without extension
  const nameWithoutExt = filename.replace(/\.mdx?$/, '');
  return (
    nameWithoutExt
      .split('-')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ') || 'Untitled Post'
  );
}

/**
 * Validate metadata structure
 * @param data - Raw metadata object from front matter
 * @returns true if metadata is valid
 */
function validateMetadata(data: Record<string, unknown>): boolean {
  // Tags must be an array if present
  if (data.tags !== undefined && !Array.isArray(data.tags)) {
    console.warn('Invalid tags format: expected array');
    return false;
  }

  // Cover image must be a string if present
  if (data.cover_image !== undefined && typeof data.cover_image !== 'string') {
    console.warn('Invalid cover_image format: expected string');
    return false;
  }

  // Title must be a string if present
  if (data.title !== undefined && typeof data.title !== 'string') {
    console.warn('Invalid title format: expected string');
    return false;
  }

  // Summary must be a string if present
  if (data.summary !== undefined && typeof data.summary !== 'string') {
    console.warn('Invalid summary format: expected string');
    return false;
  }

  // Game must be a string if present
  if (data.game !== undefined && typeof data.game !== 'string') {
    console.warn('Invalid game format: expected string');
    return false;
  }

  // Story order must be a finite number if present
  if (
    data.story_order !== undefined &&
    (typeof data.story_order !== 'number' || !Number.isFinite(data.story_order))
  ) {
    console.warn('Invalid story_order format: expected number');
    return false;
  }

  if (
    data.display_weight !== undefined &&
    (typeof data.display_weight !== 'number' || !Number.isFinite(data.display_weight))
  ) {
    console.warn('Invalid display_weight format: expected number');
    return false;
  }

  // Episode label must be a string if present
  if (data.episode_label !== undefined && typeof data.episode_label !== 'string') {
    console.warn('Invalid episode_label format: expected string');
    return false;
  }

  // Full story POV must be a string if present
  if (data.full_story_pov !== undefined && typeof data.full_story_pov !== 'string') {
    console.warn('Invalid full_story_pov format: expected string');
    return false;
  }

  // Full story tooltip must be a string if present
  if (data.full_story_tooltip !== undefined && typeof data.full_story_tooltip !== 'string') {
    console.warn('Invalid full_story_tooltip format: expected string');
    return false;
  }

  return true;
}

function normalizeDate(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim();
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return undefined;
}

function parseFrontMatter(fileContent: string) {
  if (!fileContent || typeof fileContent !== 'string') {
    throw new Error('Invalid file content');
  }
  const trimmedStart = fileContent.trimStart();
  const delimiters = trimmedStart.startsWith('+++') ? '+++' : '---';
  return matter(fileContent, { delimiters });
}

// Only <thinking> tags are supported in post titles.
// <celestial> and <abyssal> tags render as literal text in title fields.
const THINKING_TITLE_SPAN_REGEX = /<thinking\b[^>]*>([\s\S]*?)<\/thinking>/gi;

function normalizeTitleSegmentText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function sanitizeTitle(
  title: string,
): Pick<PostMetadata, 'title' | 'titleSegments'> & { hasThinkingTitle?: boolean } {
  const trimmedTitle = title.trim();
  if (!trimmedTitle) {
    return { title: '' };
  }

  const matches = Array.from(trimmedTitle.matchAll(new RegExp(THINKING_TITLE_SPAN_REGEX)));
  if (matches.length === 0) {
    return { title: trimmedTitle };
  }

  const titleSegments: TitleSegment[] = [];
  let cursor = 0;

  for (const match of matches) {
    const matchText = match[0] ?? '';
    const matchIndex = match.index ?? cursor;
    const leadingText = normalizeTitleSegmentText(trimmedTitle.slice(cursor, matchIndex));
    if (leadingText) {
      titleSegments.push({ text: leadingText, isThinking: false });
    }

    const thinkingText = normalizeTitleSegmentText(match[1] ?? '');
    if (thinkingText) {
      titleSegments.push({ text: thinkingText, isThinking: true });
    }

    cursor = matchIndex + matchText.length;
  }

  const trailingText = normalizeTitleSegmentText(trimmedTitle.slice(cursor));
  if (trailingText) {
    titleSegments.push({ text: trailingText, isThinking: false });
  }

  const strippedTitle = joinTitleSegments(titleSegments);
  if (!strippedTitle) {
    return { title: '' };
  }

  if (!titleSegments.some((segment) => segment.isThinking)) {
    return { title: strippedTitle };
  }

  return {
    title: strippedTitle,
    hasThinkingTitle: true,
    titleSegments,
  };
}

/**
 * Sanitize and normalize metadata values
 * @param data - Raw metadata object
 * @returns Sanitized metadata
 */
function sanitizeMetadata(data: Record<string, unknown>): Partial<PostMetadata> {
  const sanitized: Partial<PostMetadata> = {};

  if (typeof data.title === 'string') {
    const titleResult = sanitizeTitle(data.title);
    if (titleResult.title) {
      sanitized.title = titleResult.title;
    }
    if (titleResult.hasThinkingTitle) {
      sanitized.hasThinkingTitle = true;
      sanitized.titleSegments = titleResult.titleSegments;
    }
  }

  if (typeof data.summary === 'string') {
    sanitized.summary = data.summary.trim();
  }

  if (Array.isArray(data.tags)) {
    sanitized.tags = data.tags
      .filter((tag: unknown): tag is string => typeof tag === 'string')
      .map((tag: string) => tag.trim())
      .filter((tag: string) => tag.length > 0);
  }

  if (typeof data.cover_image === 'string') {
    sanitized.cover_image = data.cover_image.trim();
  }

  sanitized.date = normalizeDate(data.date);

  if (typeof data.author === 'string') {
    sanitized.author = data.author.trim();
  }

  if (typeof data.game === 'string') {
    sanitized.game = data.game.trim().toLowerCase();
  }

  if (typeof data.story_order === 'number' && Number.isFinite(data.story_order)) {
    sanitized.story_order = data.story_order;
  }

  if (typeof data.display_weight === 'number' && Number.isFinite(data.display_weight)) {
    sanitized.display_weight = data.display_weight;
  }

  if (typeof data.episode_label === 'string') {
    sanitized.episode_label = data.episode_label.trim();
  }

  if (data.password !== undefined) {
    sanitized.password = String(data.password).trim();
  }

  if (data.password_hint !== undefined) {
    sanitized.password_hint = String(data.password_hint).trim();
  }

  if (typeof data.full_story_pov === 'string') {
    sanitized.full_story_pov = data.full_story_pov.trim().toLowerCase();
  }

  if (typeof data.full_story_tooltip === 'string') {
    sanitized.full_story_tooltip = data.full_story_tooltip.trim();
  }

  if (typeof data.povs_enabled === 'boolean') {
    sanitized.povs_enabled = data.povs_enabled;
  }

  return sanitized;
}

/**
 * Parse a markdown blog post with front matter
 *
 * @param filename - The filename of the post (e.g., "2026-01-17.md")
 * @param fileContent - The raw content of the markdown file
 * @returns Parsed post data with metadata and content
 *
 * @example
 * ```typescript
 * const content = `---
 * title: Hello World
 * summary: My first post
 * tags: [welcome, intro]
 * ---
 *
 * # Content here`;
 *
 * const post = parsePost('2026-01-17.md', content);
 * console.log(post.metadata.title); // "Hello World"
 * ```
 */
export function parsePost(filename: string, fileContent: string): ParsedPost {
  try {
    // Validate inputs
    if (!filename || typeof filename !== 'string') {
      throw new Error('Invalid filename');
    }

    if (!fileContent || typeof fileContent !== 'string') {
      throw new Error('Invalid file content');
    }

    // Parse front matter
    const { data, content } = parseFrontMatter(fileContent);

    // Validate metadata structure
    if (!validateMetadata(data)) {
      console.warn(`Metadata validation failed for ${filename}, using defaults`);
    }

    // Sanitize and extract metadata with defaults
    const sanitizedData = sanitizeMetadata(data);
    const metadata: PostMetadata = {
      title: sanitizedData.title || extractTitleFromFilename(filename),
      hasThinkingTitle: sanitizedData.hasThinkingTitle,
      titleSegments: sanitizedData.titleSegments,
      summary: sanitizedData.summary,
      tags: sanitizedData.tags || [],
      cover_image: sanitizedData.cover_image,
      date: sanitizedData.date,
      author: sanitizedData.author,
      game: sanitizedData.game,
      story_order: sanitizedData.story_order,
      display_weight: sanitizedData.display_weight,
      episode_label: sanitizedData.episode_label,
      password: sanitizedData.password,
      password_hint: sanitizedData.password_hint,
      povs_enabled: sanitizedData.povs_enabled,
      full_story_pov: sanitizedData.full_story_pov,
      full_story_tooltip: sanitizedData.full_story_tooltip,
    };

    // Return structured post data
    // Note: Content is raw markdown, sanitization happens at render time with rehype-sanitize
    return {
      metadata,
      content: content.trim(),
      rawMarkdown: content.trim(),
      filename,
    };
  } catch (error) {
    // Error handling: return safe defaults instead of crashing
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`Error parsing ${filename}:`, errorMessage);

    return {
      metadata: {
        title: extractTitleFromFilename(filename),
        tags: [],
      },
      content: '',
      rawMarkdown: '',
      filename,
    };
  }
}

/**
 * Parse multiple posts
 * @param posts - Array of {filename, content} objects
 * @returns Array of parsed posts
 */
export function parsePosts(posts: Array<{ filename: string; content: string }>): ParsedPost[] {
  return posts.map(({ filename, content }) => parsePost(filename, content));
}

/**
 * Extract only metadata from a post (without parsing full content)
 * Useful for listing posts without loading full content
 */
export function extractMetadata(filename: string, fileContent: string): PostMetadata {
  try {
    const { data } = parseFrontMatter(fileContent);

    if (!validateMetadata(data)) {
      console.warn(`Metadata validation failed for ${filename}`);
    }

    const sanitizedData = sanitizeMetadata(data);
    return {
      title: sanitizedData.title || extractTitleFromFilename(filename),
      hasThinkingTitle: sanitizedData.hasThinkingTitle,
      titleSegments: sanitizedData.titleSegments,
      summary: sanitizedData.summary,
      tags: sanitizedData.tags || [],
      cover_image: sanitizedData.cover_image,
      date: sanitizedData.date,
      author: sanitizedData.author,
      game: sanitizedData.game,
      story_order: sanitizedData.story_order,
      episode_label: sanitizedData.episode_label,
      password: sanitizedData.password,
      password_hint: sanitizedData.password_hint,
      povs_enabled: sanitizedData.povs_enabled,
      full_story_pov: sanitizedData.full_story_pov,
      full_story_tooltip: sanitizedData.full_story_tooltip,
    };
  } catch (error) {
    console.error(`Error extracting metadata from ${filename}:`, error);
    return {
      title: extractTitleFromFilename(filename),
      tags: [],
    };
  }
}
