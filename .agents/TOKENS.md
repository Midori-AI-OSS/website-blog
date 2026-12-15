# Content Token & Shortcode Reference

This document is the canonical authoring guide for all custom tokens, shortcodes, and front matter fields used in blog and lore posts.

---

## Quick Reference

| Token / Field | Scope | Description |
|---|---|---|
| `{{image: <path>}}` | Blog + Lore | Embeds a Lore or shared-folder image with post-specific fallback behavior |
| `{{speciescard: lore/<slug>}}` | Lore only | Injects a species care card embed |
| `<thinking>...</thinking>` | Blog + Lore | Renders text with animated gradient styling |
| `<celestial>...</celestial>` | Blog + Lore | Renders text in a fictional Celestial font (sans-serif) |
| `<abyssal>...</abyssal>` | Blog + Lore | Renders text with a glitchy fictional Abyssal font switch |
| `"dialogue quotes"` | Blog + Lore | Applies automatic dialogue coloring to quoted text |
| Front matter fields | Blog + Lore | Post metadata: title, summary, tags, dates, passwords, etc. |

---

## `{{image: <path>}}`

**Scope:** Blog + Lore

**Syntax:**
```
{{image: /lore/slug/filename.png}}
{{image: /shared/<owner>/filename.png}}
```

Whitespace around the colons and path is flexible — all of these work:
```
{{image: /lore/slug/file.png}}
{{ image : /lore/slug/file.png }}
{{  image:  /lore/slug/file.png  }}
```

**Behavior:** Replaced with an embedded post image. Paths under `/lore/` continue to use existing Lore assets. Paths under `/shared/<owner>/` use the shared owner folder in `public/shared/<owner>/`. Shared images can be referenced from Blog or Lore post bodies; `cover_image` and ordinary Markdown images keep their normal rendering path and receive fingerprints under the same cache policy. Local image sources and any fallback image are fingerprinted from their file bytes with SHA-256.

If the specified image file is not found, fallback behavior depends on the content type:

1. Requested image file
2. The post's cover image, when available. For Lore posts, this is usually the game's cover image associated with the post.
3. A static placeholder graphic if the post cover is also unavailable.

Blog and Lore post covers are fingerprinted too, and use the static placeholder when unavailable.

**Caching and fallbacks:**
- Fingerprinted image API URLs are served with `Cache-Control: public, max-age=31536000, immutable`. A changed image gets a new URL because its content fingerprint changes; publication dates do not control image freshness.
- The image API checks that the supplied fingerprint matches the current file. An old fingerprint is rejected rather than serving new bytes at an old immutable URL.
- When an image-token file is unavailable, Lore posts try the post's cover image and then the static placeholder. Blog posts use their cover image, which itself falls back to the static placeholder when unavailable. The fallback image receives its own fingerprint.

**Usage rules:**
- Available in Blog and Lore post bodies. Blog posts may use this image token; other Lore-only `{{...}}` tokens remain unavailable.
- Use `/lore/...` for existing Lore assets or `/shared/<owner>/...` for shared owner-folder assets.
- Shared folders are flat by owner: Blog owners use the post date, and Lore owners use the stable post slug. Matching owner names intentionally share a folder.
- Shared image paths identify files under `public/shared/<owner>/`. The content fingerprint controls freshness, regardless of the owner post date; matching Blog and Lore owner names intentionally use the same folder.
- Token is not nestable — the image path must be a plain string.

---

## `{{speciescard: lore/<slug>}}`

**Scope:** Lore only

**Syntax:**
```
{{speciescard: lore/w-e-a-v-e}}
```

An optional version parameter can be appended:
```
{{speciescard: lore/w-e-a-v-e?version=1.0}}
```

**Behavior:** Injects a species care card embed into the post content. The card renders species-specific information (habitat, diet, behavior, etc.) with its own styling.

**Auto-grouping:** When two or more speciescard tokens appear consecutively with no text or other tokens between them, they are automatically grouped into a responsive grid layout. If tokens are separated by other content, each renders as a standalone card.

**Usage rules:**
- Only available in lore posts.
- Blog test fixtures must not use Lore-only tokens such as speciescard. The dedicated `/blog/test/image-tokens` page may use `{{image: ...}}`.
- The slug references a species defined in lore data.
- Token is not nestable.

---

## `<thinking>...</thinking>`

**Scope:** Blog + Lore

**Syntax — Inline variant:**
```markdown
Some paragraph text with <thinking>hidden insight</thinking> inline.
```

**Syntax — Block variant:**
```markdown
<thinking>
A longer passage of thought
that spans multiple lines.
</thinking>
```

**Behavior:** Both variants render the enclosed text with animated gradient text styling. The inline variant applies this styling within the flow of a paragraph. The block variant renders as a standalone styled block.

**Usage in titles:** The `<thinking>` tag also works inside the `title` front matter field. When used in a title:
- The tag markup is stripped from the displayed title text.
- The content inside the tag receives animated styling.
- In lore posts, the thinking text gets enhanced glitch visual effects.

**Usage rules:**
- Tags must be properly closed; unclosed `<thinking>` is treated as literal text.
- Nesting other tokens inside `<thinking>` is not supported.

---

## `<celestial>...</celestial>`

**Scope:** Blog + Lore

**Syntax:**
```markdown
<celestial>Fictional celestial text</celestial>
```

**Reveal variant:**
```markdown
<celestial:R>Hidden text that reveals on hover</celestial>
```

**Behavior:** Renders enclosed text in a custom Celestial font (a fictional sans-serif typeface). The reveal variant starts in Celestial, then on hover backspaces the fictional text, swaps to the inherited readable font, and types the text back in. On mouseleave, it waits 5 seconds before reversing back to Celestial. The cursor appears only while the typewriter animation is active.

**TTS behavior:** An unmarked tag means the speaking viewpoint does not understand Celestial. TTS plays a bell-only phrase blended from bright handbells and a lower church-bell sound at 6 dB below the original effect level; the sound profile is shared regardless of speaker. A `:R` tag marks understood Celestial and uses the normal TTS voice. The tagged words are highlighted during playback. For unmarked Celestial, sentence punctuation selects a statement, question, or emphatic bell contour.

**Usage rules:**
- Inline only — always renders as `<span>`, never as a block element.
- Tags must be properly opened and closed with matching language ID. `</celestial>` only closes `<celestial>`; `</abyssal>` only closes `<abyssal>`.
- The `:R` flag goes on the opening tag only, not the closing tag.
- Not supported in post titles — `<celestial>` / `<abyssal>` render as literal text in title fields.
- Stray or unmatched tags are silently dropped; the enclosed text remains visible.

---

## `<abyssal>...</abyssal>`

**Scope:** Blog + Lore

**Syntax:**
```markdown
<abyssal>Fictional abyssal text</abyssal>
```

**Reveal variant:**
```markdown
<abyssal:R>Hidden text that reveals on hover</abyssal>
```

**Behavior:** Renders enclosed text with a fictional Abyssal font treatment. The reveal variant starts in Abyssal, then on hover backspaces the fictional text, swaps to the inherited readable font, and types the text back in. On mouseleave, it waits 5 seconds before reversing back to Abyssal. The cursor appears only while the typewriter animation is active.

**TTS behavior:** An unmarked tag means the speaking viewpoint does not understand Abyssal. TTS uses overlapping forward and reversed whispers without centered speech, with both layers 6 dB louder than their original effect levels. A `:R` tag marks understood Abyssal and uses centered speech with one quiet forward whisper underneath; this understood-language mix is unchanged. The tagged words are highlighted during playback.

**Usage rules:**
- Inline only — always renders as `<span>`, never as a block element.
- Tags must be properly opened and closed with matching language ID. `</abyssal>` only closes `<abyssal>`; `</celestial>` only closes `<celestial>`.
- The `:R` flag goes on the opening tag only, not the closing tag.
- Not supported in post titles — `<celestial>` / `<abyssal>` render as literal text in title fields.
- Stray or unmatched tags are silently dropped; the enclosed text remains visible.

---

## `"dialogue quotes"`

**Scope:** Blog + Lore

**Behavior:** Any text wrapped in standard straight double quotes (`"`) is automatically detected and rendered with dialogue styling (colored text distinct from narration). This applies to all quote-wrapped text in post bodies.

**Curly quote normalization:** Curly/smart quotes (`""`) are automatically normalized to straight quotes (`"`) at render time, so even if source markdown contains curly quotes, they still get dialogue styling. However, curly quotes should not be relied upon — authors should use straight quotes in source files.

**Exclusions:** Dialogue styling does **not** apply inside:
- Code blocks (`code`/`pre` elements)
- Blockquotes
- `<script>` elements
- `<style>` elements

**Usage rules:**
- Curly double quotes are banned in `blog/posts/*.md` and `lore/posts/*.md` source files. Use straight double quotes (`"`) instead.
- Single quotes are unaffected by this system.

---

## Front Matter Fields

**Scope:** Blog + Lore

Available front matter fields for both blog and lore posts:

| Field | Required | Description |
|---|---|---|
| `title` | Yes | Post title. Supports `<thinking>...</thinking>` tags for animated styling. |
| `summary` | No | Short description shown in previews and listings. |
| `tags` | No | Comma-separated list of tags for filtering and categorization. |
| `cover_image` | No | Path to a cover/hero image for the post. |
| `date` | No | Publication date. **Future dates** cause the post to render as a scheduled teaser card instead of showing full content. |
| `author` | No | Author display name. |
| `game` | No | Associates the post with a specific game (used for lore context and fallback images). |
| `story_order` | No | Numeric ordering field for story sequences. |
| `episode_label` | No | Label for season/episode identification (e.g. "Season 1, Episode 3"). |
| `password` | No | Enables password-gated content. Readers must enter this password to view the post. |
| `password_hint` | No | A hint shown to readers before they enter the password. Only relevant when `password` is set. |
| `full_story_pov` | No | Point-of-view attribution for full-story entries. |
| `full_story_tooltip` | No | Tooltip text displayed alongside full-story links. |

### Special behaviors

- **Scheduled posts:** Set `date` to a future value to show only a teaser card until that date passes. The full content is hidden until the scheduled date.
- **Password-gated content:** When `password` is set, the post body is hidden behind a password form. The `password_hint` is displayed as a clue. Use without `password_hint` if you want no hint shown.
- **Date format:** Use ISO 8601 date strings (e.g. `2025-06-26` or `2025-06-26T12:00:00Z`).

---

## Cross-Cutting Rules

- Blog renderer fixtures must not use Lore-only tokens. The dedicated `/blog/test/image-tokens` fixture may use image tokens only; speciescard and other Lore-only tokens stay prohibited in Blog.
- Lore image and species card examples are covered together at `/lore/test/lore-tokens`.
- **Curly quotes** (`""`) should be avoided in source markdown. Use straight double quotes (`"`) even though curly quotes are auto-normalized at render time.
- **Tokens are not nestable.** Image tokens resolve first at the string level, then speciescard tokens split markdown into segments, then react-markdown handles everything else. You cannot put one token inside another.
