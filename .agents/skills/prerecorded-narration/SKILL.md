# Prerecorded narration packages

Use this workflow to add or maintain lossless statement recordings for a Blog or Lore post. A valid package is preferred automatically by the existing TTS player; missing or invalid packages use generated TTS.

## Export the current speech document

From the repository root, use `scripts/dev-container.sh exec` for the commands below. Export the canonical speech text, fictional-language spans, UTF-16 offsets, and content fingerprint:

```sh
scripts/dev-container.sh exec bun run narration:export -- blog <post-slug> --output /tmp/speech-document.json
scripts/dev-container.sh exec bun run narration:export -- lore <post-slug> --output /tmp/speech-document.json
```

The slug is the post filename without `.md`. TTS fixture posts are also available as `blog-prerecorded-tts-test` and `lore-prerecorded-tts-test`.

## Prepare the local tool environment

From the repository root, install the small prerecorded-narration environment:

```sh
scripts/dev-container.sh exec env \
  UV_PROJECT_ENVIRONMENT=/tmp/website-blog-prerecorded-narration-venv \
  uv sync --project tts/narration-tools
```

This environment contains `soundfile` for the prepare, split, and validation tools. It does not install the speech-synthesis runtime or download a speech model.

List the current statement order before recording. The printed text and order define the filenames:

```sh
scripts/dev-container.sh exec env \
  UV_PROJECT_ENVIRONMENT=/tmp/website-blog-prerecorded-narration-venv \
  uv run --project tts/narration-tools \
  python tts/prepare_narration.py \
  --document /tmp/speech-document.json --list-statements
```

Record each row as a separate FLAC file named `00000001.flac`, `00000002.flac`, and so on. Statement filenames always follow canonical statement order, even when interludes are inserted into playback. Interlude assets use `interludes/00000001.flac`, `interludes/00000002.flac`, and so on. Keep all files in one package at the same sample rate, channel count, and PCM bit depth. Record the statement exactly as printed. Keep unmarked and understood fictional-language statements distinct as listed.

For a continuous imported narration, review each statement boundary in an audio editor and write the zero-based sample positions to an alignment file. Include the exact speech-document hash, sample rate, and SHA-256 of the source FLAC so stale boundaries cannot be reused accidentally:

```json
{
  "content_hash": "<hash from speech-document.json>",
  "source_sha256": "<sha256 of continuous.flac>",
  "sample_rate": 48000,
  "sample_boundaries": [0, 97440, 186720, 302400]
}
```

There must be one more boundary than statements. The first is sample `0`, the last is the source's complete sample count, and each boundary must increase. Correct the boundary list after listening through the cut points, then split without changing sample rate, channels, or PCM bit depth:

```sh
scripts/dev-container.sh exec env \
  UV_PROJECT_ENVIRONMENT=/tmp/website-blog-prerecorded-narration-venv \
  uv run --project tts/narration-tools \
  python tts/split_narration.py \
  --document /tmp/speech-document.json \
  --source /tmp/continuous.flac \
  --alignment /tmp/alignment.json \
  --output /tmp/statement-recordings
```

## Prepare or update a package

Place new or replacement recordings in a directory using the current statement filenames, then run a dry run:

```sh
scripts/dev-container.sh exec env \
  UV_PROJECT_ENVIRONMENT=/tmp/website-blog-prerecorded-narration-venv \
  uv run --project tts/narration-tools \
  python tts/prepare_narration.py \
  --document /tmp/speech-document.json \
  --recordings /tmp/new-recordings
```

The tool matches existing statements by spoken text, language mode, and nearby context. It reuses matching FLACs, asks for a new file when a statement changed or repeated text is ambiguous, preserves matching pause and interlude settings, and reports removed recordings. This also retains unaffected files when statements are inserted, removed, or moved. Add `--write` only when the dry-run report is correct; it stages the complete package and validates it before replacing the old directory.

`--manifest-options /tmp/narration-options.json` can set statement pauses and add interludes. Example:

```json
{
  "statements": {
    "1": { "pause_after_ms": 500 }
  },
  "interludes": [
    {
      "after_statement": 1,
      "kind": "ambience",
      "file": "ambience.flac",
      "transition_after_ms": 300
    }
  ]
}
```

Relative interlude file paths are resolved from the options file. Supported interlude kinds are `music`, `ambience`, and `sound_effect`. Pauses are limited to 120 seconds and crossfades to 10 seconds. A statement cannot have both a pause and a crossfade. Set `drop_existing_interludes` to `true` to remove interludes that are no longer wanted.

## Validate

Run the repository validator before committing:

```sh
scripts/dev-container.sh exec bun run validate:narration
```

It checks every `blog/audio/<slug>` and `lore/audio/<slug>` package against the current post and TTS test fixtures, decodes every FLAC, checks statement coverage, UTF-16 ranges, fictional-language metadata, source hashes, file order, and interlude placement. The same validator runs in CI.
