"""Repository-backed, lossless prerecorded narration package validation.

The authored manifest records UTF-16 speech-document offsets, source text,
statement order, and optional non-speech transitions. Audio bytes are decoded
and fingerprinted before a package is trusted.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import soundfile as sf

OFFSET_UNIT = "utf16_code_units"
MANIFEST_VERSION = 1
STATEMENT_FILE_RE = re.compile(r"^[0-9]{8}\.flac$")
INTERLUDE_FILE_RE = re.compile(r"^interludes/[0-9]{8}\.flac$")
ALLOWED_INTERLUDES = {"music", "ambience", "sound_effect"}
MAX_PAUSE_MS = 120_000
MAX_TRANSITION_MS = 10_000


class NarrationValidationError(ValueError):
    def __init__(self, errors: list[str]):
        self.errors = errors
        super().__init__("; ".join(errors))


@dataclass(frozen=True)
class NarrationSegment:
    entry: dict[str, Any]
    path: Path
    sample_rate: int
    channels: int
    subtype: str
    frames: int
    sha256: str


@dataclass(frozen=True)
class NarrationPackage:
    root: Path
    manifest: dict[str, Any]
    segments: list[NarrationSegment]
    sample_rate: int
    channels: int
    subtype: str
    source_fingerprint: str


class _Utf16OffsetMap:
    def __init__(self, text: str):
        self.codepoint_to_utf16 = [0]
        offset = 0
        for character in text:
            offset += 2 if ord(character) > 0xFFFF else 1
            self.codepoint_to_utf16.append(offset)
        self.utf16_to_codepoint = {
            value: index for index, value in enumerate(self.codepoint_to_utf16)
        }

    def to_codepoint(self, value: int) -> int | None:
        return self.utf16_to_codepoint.get(value)

    def to_utf16(self, value: int) -> int:
        return self.codepoint_to_utf16[value]


def _sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _canonical_json(value: Any) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")


def spoken_key(value: str) -> str:
    """Normalize only formatting and terminal punctuation for safe reuse checks."""
    normalized = unicodedata.normalize("NFC", value)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    normalized = re.sub(r"[.!?…]+([\"'’”)]*)$", r"\1", normalized)
    return normalized.casefold()


def _split_long_range(text: str, start: int, end: int, max_chars: int) -> list[tuple[int, int]]:
    ranges: list[tuple[int, int]] = []
    cursor = start
    while cursor < end:
        proposed_end = min(cursor + max_chars, end)
        if proposed_end < end:
            boundary = text.rfind(" ", cursor, proposed_end + 1)
            if boundary > cursor:
                proposed_end = boundary
        while cursor < proposed_end and text[cursor] == " ":
            cursor += 1
        while proposed_end > cursor and text[proposed_end - 1] == " ":
            proposed_end -= 1
        if proposed_end <= cursor:
            proposed_end = min(cursor + max_chars, end)
        ranges.append((cursor, proposed_end))
        cursor = proposed_end
        while cursor < end and text[cursor] == " ":
            cursor += 1
    return ranges


def statement_ranges(document: dict[str, Any], max_chunk_chars: int = 960) -> list[dict[str, Any]]:
    """Return sentence and fictional-language ranges in Python code-point offsets."""
    text = str(document["text"])
    offsets = _Utf16OffsetMap(text)
    paragraphs = document.get("paragraphs", [])
    language_spans = document.get("language_spans", [])
    statements: list[dict[str, Any]] = []

    for paragraph_index, paragraph in enumerate(paragraphs):
        paragraph_start = offsets.to_codepoint(int(paragraph["start"]))
        paragraph_end = offsets.to_codepoint(int(paragraph["end"]))
        if paragraph_start is None or paragraph_end is None:
            raise ValueError("Speech paragraph offsets must align to UTF-16 code-point boundaries")
        paragraph_text = text[paragraph_start:paragraph_end]
        relative_start = 0
        boundaries = list(re.finditer(r"[.!?](?:[\"')\]]*)\s+", paragraph_text))
        relative_ranges: list[tuple[int, int]] = []
        for boundary in boundaries:
            sentence_end = len(boundary.group(0).rstrip()) + boundary.start()
            relative_ranges.append((relative_start, sentence_end))
            relative_start = boundary.end()
        relative_ranges.append((relative_start, len(paragraph_text)))

        for range_start, range_end in relative_ranges:
            start = paragraph_start + range_start
            end = paragraph_start + range_end
            while start < end and text[start] == " ":
                start += 1
            while end > start and text[end - 1] == " ":
                end -= 1
            if start >= end:
                continue
            sentence_text = text[start:end]
            contour = "emphatic" if "!" in sentence_text else "question" if "?" in sentence_text else "statement"
            utf16_start = offsets.to_utf16(start)
            utf16_end = offsets.to_utf16(end)
            cuts = {start, end}
            relevant_spans: list[tuple[int, int, dict[str, Any]]] = []
            for span in language_spans:
                if int(span["start"]) >= utf16_end or int(span["end"]) <= utf16_start:
                    continue
                span_start = offsets.to_codepoint(int(span["start"]))
                span_end = offsets.to_codepoint(int(span["end"]))
                if span_start is None or span_end is None:
                    raise ValueError("Language span offsets must align to UTF-16 code-point boundaries")
                span_start = max(start, span_start)
                span_end = min(end, span_end)
                if span_start < span_end:
                    cuts.update((span_start, span_end))
                    relevant_spans.append((span_start, span_end, span))

            for segment_start, segment_end in zip(sorted(cuts), sorted(cuts)[1:]):
                while segment_start < segment_end and text[segment_start] == " ":
                    segment_start += 1
                while segment_end > segment_start and text[segment_end - 1] == " ":
                    segment_end -= 1
                if segment_start >= segment_end:
                    continue
                active_span = next(
                    (
                        span
                        for span_start, span_end, span in relevant_spans
                        if span_start <= segment_start and segment_end <= span_end
                    ),
                    None,
                )
                if not re.search(r"\w", text[segment_start:segment_end], flags=re.UNICODE):
                    continue
                active_span_end = offsets.to_codepoint(int(active_span["end"])) if active_span else None
                for bounded_start, bounded_end in _split_long_range(
                    text, segment_start, segment_end, max_chunk_chars
                ):
                    speech_text = text[bounded_start:bounded_end]
                    if (
                        active_span_end == bounded_end
                        and bounded_end < end
                        and bounded_end == segment_end
                    ):
                        suffix = text[bounded_end:end]
                        if re.fullmatch(r"[.!?]+[\"')\]]*", suffix):
                            speech_text += suffix
                    statements.append(
                        {
                            "start": bounded_start,
                            "end": bounded_end,
                            "speech_text": speech_text,
                            "paragraph": paragraph_index,
                            "kind": paragraph["kind"],
                            "language": active_span.get("language") if active_span else None,
                            "understood": bool(active_span.get("understood", False)) if active_span else False,
                            "contour": contour,
                        }
                    )
    return statements


def _read_manifest(path: Path) -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise NarrationValidationError([f"Could not read manifest.json: {error}"]) from error
    if not isinstance(payload, dict):
        raise NarrationValidationError(["manifest.json must contain a JSON object"])
    return payload


def _validate_flac(path: Path) -> tuple[int, int, str, int]:
    try:
        info = sf.info(str(path))
        if info.format != "FLAC":
            raise NarrationValidationError([f"{path.name} is not FLAC audio"])
        if info.frames <= 0 or info.samplerate <= 0 or info.channels <= 0:
            raise NarrationValidationError([f"{path.name} has invalid audio dimensions"])
        # Decode in bounded blocks so truncated or corrupt frames are caught
        # without reading a potentially long recording into memory.
        with sf.SoundFile(str(path)) as audio:
            decoded = 0
            while decoded < info.frames:
                block = audio.read(min(262_144, info.frames - decoded), dtype="float32", always_2d=True)
                if block.shape[0] == 0:
                    raise NarrationValidationError([f"{path.name} ended before its declared sample count"])
                decoded += int(block.shape[0])
        return int(info.samplerate), int(info.channels), str(info.subtype), int(info.frames)
    except NarrationValidationError:
        raise
    except Exception as error:  # libsndfile reports truncated and invalid FLAC frames here
        raise NarrationValidationError([f"Could not decode {path.name}: {error}"]) from error


def validate_narration_package(
    package_dir: Path,
    document_hash: str,
    expected_statements: list[dict[str, Any]],
) -> NarrationPackage:
    """Validate one package against the current canonical TTS statements."""
    root = package_dir.resolve(strict=True)
    manifest_path = root / "manifest.json"
    if manifest_path.is_symlink() or not manifest_path.is_file():
        raise NarrationValidationError(["manifest.json is missing or is not a regular file"])
    manifest = _read_manifest(manifest_path)
    errors: list[str] = []

    if (
        not isinstance(manifest.get("version"), int)
        or isinstance(manifest.get("version"), bool)
        or manifest.get("version") != MANIFEST_VERSION
    ):
        errors.append(f"manifest version must be {MANIFEST_VERSION}")
    if manifest.get("format") != "FLAC":
        errors.append('manifest format must be "FLAC"')
    if manifest.get("offset_unit") != OFFSET_UNIT:
        errors.append(f"offset_unit must be {OFFSET_UNIT}")
    source_document_hash = manifest.get("document_hash")
    if not isinstance(source_document_hash, str) or not re.fullmatch(r"[a-f0-9]{64}", source_document_hash):
        errors.append("document_hash must be a lowercase SHA-256 fingerprint")
    elif source_document_hash != document_hash:
        errors.append("document_hash does not match current speech content")

    statements = manifest.get("statements")
    interludes = manifest.get("interludes", [])
    if not isinstance(statements, list):
        statements = []
        errors.append("statements must be an array")
    if not isinstance(interludes, list):
        interludes = []
        errors.append("interludes must be an array when present")
    if len(statements) != len(expected_statements):
        errors.append(
            f"statement coverage is {len(statements)} recordings for {len(expected_statements)} current statements"
        )

    segments: list[tuple[int, dict[str, Any]]] = []
    for index, row in enumerate(statements):
        if not isinstance(row, dict):
            errors.append(f"statement {index + 1} must be an object")
            continue
        row_order = row.get("statement_order")
        if not isinstance(row_order, int) or isinstance(row_order, bool) or row_order != index + 1:
            errors.append(f"statement {index + 1} has the wrong statement_order")
        row_audio_order = row.get("order", -1)
        if not isinstance(row_audio_order, int) or isinstance(row_audio_order, bool):
            errors.append(f"statement {index + 1} has an invalid audio order")
        segments.append((row_audio_order, row))

        if index >= len(expected_statements):
            continue
        expected = expected_statements[index]
        filename = row.get("file")
        if not isinstance(filename, str) or filename != f"{index + 1:08d}.flac":
            errors.append(f"statement {index + 1} must use its sequential eight-digit FLAC filename")
        for offset_field in ("start", "end"):
            value = row.get(offset_field)
            if not isinstance(value, int) or isinstance(value, bool):
                errors.append(f"statement {index + 1} {offset_field} offset must be an integer")
        if row.get("start") != expected["start"] or row.get("end") != expected["end"]:
            errors.append(f"statement {index + 1} speech offsets are outdated")
        paragraph = row.get("paragraph")
        if not isinstance(paragraph, int) or isinstance(paragraph, bool):
            errors.append(f"statement {index + 1} paragraph must be an integer")
        if row.get("paragraph") != expected["paragraph"] or row.get("kind") != expected["kind"]:
            errors.append(f"statement {index + 1} paragraph or speech kind does not match")
        if row.get("language") != expected.get("language") or bool(row.get("understood", False)) != bool(expected.get("understood", False)):
            errors.append(f"statement {index + 1} fictional-language metadata does not match")

        recorded_text = row.get("text")
        if not isinstance(recorded_text, str):
            errors.append(f"statement {index + 1} must store its canonical text for reconciliation")
            continue
        recorded_text_hash = _sha256_bytes(recorded_text.encode("utf-8"))
        if row.get("text_hash") != recorded_text_hash:
            errors.append(f"statement {index + 1} text_hash does not match its stored text")
        if row.get("spoken_hash") != _sha256_bytes(spoken_key(recorded_text).encode("utf-8")):
            errors.append(f"statement {index + 1} spoken_hash does not match its stored text")
        if spoken_key(recorded_text) != spoken_key(expected["text"]):
            errors.append(f"statement {index + 1} spoken text has changed and needs a new recording")
        for context_field in ("context_before_hash", "context_after_hash"):
            if row.get(context_field) != expected.get(context_field):
                errors.append(f"statement {index + 1} {context_field} is outdated")

        pause_ms = row.get("pause_after_ms", 0)
        transition_ms = row.get("transition_after_ms", 0)
        if not isinstance(pause_ms, int) or isinstance(pause_ms, bool) or not 0 <= pause_ms <= MAX_PAUSE_MS:
            errors.append(f"statement {index + 1} pause_after_ms is outside the supported range")
        if not isinstance(transition_ms, int) or isinstance(transition_ms, bool) or not 0 <= transition_ms <= MAX_TRANSITION_MS:
            errors.append(f"statement {index + 1} transition_after_ms is outside the supported range")
        if pause_ms and transition_ms:
            errors.append(f"statement {index + 1} cannot combine pause_after_ms and transition_after_ms")

    for index, row in enumerate(interludes):
        if not isinstance(row, dict):
            errors.append(f"interlude {index + 1} must be an object")
            continue
        if not isinstance(row.get("kind"), str) or row.get("kind") not in ALLOWED_INTERLUDES:
            errors.append(f"interlude {index + 1} kind must be music, ambience, or sound_effect")
        after_statement = row.get("after_statement")
        if not isinstance(after_statement, int) or isinstance(after_statement, bool) or not 1 <= after_statement <= len(expected_statements):
            errors.append(f"interlude {index + 1} must identify an existing after_statement")
        interlude_order = row.get("interlude_order")
        if (
            not isinstance(interlude_order, int)
            or isinstance(interlude_order, bool)
            or interlude_order != index + 1
        ):
            errors.append(f"interlude {index + 1} has the wrong interlude_order")
        if row.get("file") != f"interludes/{index + 1:08d}.flac":
            errors.append(f"interlude {index + 1} must use its sequential FLAC filename under interludes/")
        row_audio_order = row.get("order", -1)
        if not isinstance(row_audio_order, int) or isinstance(row_audio_order, bool):
            errors.append(f"interlude {index + 1} has an invalid audio order")
        segments.append((row_audio_order, row))
        transition_ms = row.get("transition_after_ms", 0)
        if not isinstance(transition_ms, int) or isinstance(transition_ms, bool) or not 0 <= transition_ms <= MAX_TRANSITION_MS:
            errors.append(f"interlude {index + 1} transition_after_ms is outside the supported range")

    segments.sort(key=lambda item: item[0] if isinstance(item[0], int) else -1)
    expected_statement_order = 0
    last_statement_order = 0
    expected_file_names: list[str] = []
    for file_order, (order, row) in enumerate(segments, start=1):
        if not isinstance(order, int) or isinstance(order, bool) or order != file_order:
            errors.append("audio segment order must be sequential with no duplicates or gaps")
        if "statement_order" in row:
            expected_statement_order += 1
            if row.get("statement_order") != expected_statement_order:
                errors.append("spoken statements must keep their normalized document order")
            expected_name = f"{expected_statement_order:08d}.flac"
            last_statement_order = expected_statement_order
        else:
            interlude_order = row.get("interlude_order")
            expected_name = (
                f"interludes/{interlude_order:08d}.flac"
                if isinstance(interlude_order, int) and not isinstance(interlude_order, bool)
                else "interludes/invalid.flac"
            )
            if row.get("after_statement") != last_statement_order:
                errors.append("interludes must appear after the statement named by after_statement")
        expected_file_names.append(expected_name)
        if row.get("file") != expected_name:
            errors.append(f"audio segment {file_order} must use {expected_name}")

    actual_file_names = sorted(
        path.relative_to(root).as_posix() for path in root.rglob("*.flac")
    )
    if actual_file_names != sorted(expected_file_names):
        errors.append("FLAC files do not exactly match the files listed in the manifest")

    declared_sample_rate = manifest.get("sample_rate")
    declared_channels = manifest.get("channels")
    declared_subtype = manifest.get("subtype")
    if not isinstance(declared_sample_rate, int) or isinstance(declared_sample_rate, bool) or declared_sample_rate <= 0:
        errors.append("sample_rate must be a positive integer")
    if not isinstance(declared_channels, int) or isinstance(declared_channels, bool) or declared_channels <= 0:
        errors.append("channels must be a positive integer")
    if not isinstance(declared_subtype, str) or declared_subtype not in {"PCM_16", "PCM_24", "PCM_32"}:
        errors.append("subtype must be PCM_16, PCM_24, or PCM_32")

    validated_segments: list[NarrationSegment] = []
    for order, row in segments:
        filename = row.get("file")
        is_statement = "statement_order" in row
        valid_filename = (
            isinstance(filename, str)
            and (
                STATEMENT_FILE_RE.fullmatch(filename)
                if is_statement
                else INTERLUDE_FILE_RE.fullmatch(filename)
            )
        )
        if not valid_filename:
            continue
        path = root / filename
        expected_parent = root if is_statement else root / "interludes"
        if (
            path.is_symlink()
            or expected_parent.is_symlink()
            or path.parent.resolve() != expected_parent.resolve()
            or not path.is_file()
        ):
            errors.append(f"{filename} is missing or escapes the narration package")
            continue
        try:
            sample_rate, channels, subtype, frames = _validate_flac(path)
            if sample_rate != declared_sample_rate or channels != declared_channels or subtype != declared_subtype:
                errors.append(f"{filename} audio format differs from the package manifest")
            if validated_segments and (
                sample_rate != validated_segments[0].sample_rate
                or channels != validated_segments[0].channels
                or subtype != validated_segments[0].subtype
            ):
                errors.append("all recordings in a package must use the same sample rate, bit depth, and channels")
            validated_segments.append(
                NarrationSegment(row, path, sample_rate, channels, subtype, frames, _sha256_file(path))
            )
        except NarrationValidationError as error:
            errors.extend(error.errors)

    validated_by_order: dict[int, NarrationSegment] = {}
    for segment in validated_segments:
        order = segment.entry.get("order")
        if isinstance(order, int) and not isinstance(order, bool):
            validated_by_order[order] = segment
    for order, row in segments:
        if not isinstance(order, int) or isinstance(order, bool):
            continue
        transition_ms = row.get("transition_after_ms", 0)
        if not isinstance(transition_ms, int) or isinstance(transition_ms, bool) or transition_ms <= 0:
            continue
        current = validated_by_order.get(order)
        following = validated_by_order.get(order + 1)
        if current is None:
            continue
        if following is None:
            errors.append(f"transition after final audio segment {order} has no following recording")
            continue
        transition_samples = round(current.sample_rate * transition_ms / 1000)
        if transition_samples > min(current.frames, following.frames):
            errors.append(
                f"transition after audio segment {order} exceeds an adjacent recording"
            )

    if errors:
        raise NarrationValidationError(errors)

    fingerprint_payload = {
        "manifest": manifest,
        "assets": [
            {
                "order": order,
                "file": segment.path.relative_to(root).as_posix(),
                "sha256": segment.sha256,
            }
            for order, segment in enumerate(validated_segments, start=1)
        ],
    }
    source_fingerprint = _sha256_bytes(_canonical_json(fingerprint_payload))
    return NarrationPackage(
        root=root,
        manifest=manifest,
        segments=validated_segments,
        sample_rate=int(declared_sample_rate),
        channels=int(declared_channels),
        subtype=str(declared_subtype),
        source_fingerprint=source_fingerprint,
    )


def build_source_manifest(
    document_hash: str,
    expected_statements: list[dict[str, Any]],
    audio_files: list[Path],
    sample_rate: int,
    channels: int,
    subtype: str,
) -> dict[str, Any]:
    """Build manifest rows for already aligned sequential FLAC statement files."""
    if len(audio_files) != len(expected_statements):
        raise NarrationValidationError(
            [f"received {len(audio_files)} FLAC files for {len(expected_statements)} statements"]
        )
    statements: list[dict[str, Any]] = []
    for index, (expected, source_path) in enumerate(zip(expected_statements, audio_files, strict=True), start=1):
        actual = _validate_flac(source_path)
        if actual[:3] != (sample_rate, channels, subtype):
            raise NarrationValidationError([f"{source_path.name} does not match the requested package audio format"])
        text = str(expected["text"])
        statements.append(
            {
                "order": index,
                "statement_order": index,
                "file": f"{index:08d}.flac",
                "start": expected["start"],
                "end": expected["end"],
                "paragraph": expected["paragraph"],
                "kind": expected["kind"],
                "language": expected.get("language"),
                "understood": bool(expected.get("understood", False)),
                "text": text,
                "text_hash": _sha256_bytes(text.encode("utf-8")),
                "spoken_hash": _sha256_bytes(spoken_key(text).encode("utf-8")),
                "context_before_hash": expected.get("context_before_hash"),
                "context_after_hash": expected.get("context_after_hash"),
                "pause_after_ms": 0,
                "transition_after_ms": 0,
            }
        )
    return {
        "version": MANIFEST_VERSION,
        "format": "FLAC",
        "offset_unit": OFFSET_UNIT,
        "document_hash": document_hash,
        "sample_rate": sample_rate,
        "channels": channels,
        "subtype": subtype,
        "statements": statements,
        "interludes": [],
    }


def reconcile_recordings(
    existing_manifest: dict[str, Any], expected_statements: list[dict[str, Any]]
) -> tuple[dict[int, dict[str, Any]], list[int], list[dict[str, Any]]]:
    """Match unchanged recordings by speech and disambiguate repeats by context."""
    old_rows = existing_manifest.get("statements", [])
    if not isinstance(old_rows, list):
        return {}, list(range(1, len(expected_statements) + 1)), []
    unused = [row for row in old_rows if isinstance(row, dict)]
    matches: dict[int, dict[str, Any]] = {}
    ambiguous: list[int] = []

    for new_order, expected in enumerate(expected_statements, start=1):
        candidates = [
            row
            for row in unused
            if isinstance(row.get("text"), str)
            and spoken_key(row["text"]) == spoken_key(str(expected["text"]))
            and row.get("kind") == expected.get("kind")
            and row.get("language") == expected.get("language")
            and bool(row.get("understood", False))
            == bool(expected.get("understood", False))
        ]
        if len(candidates) > 1:
            contextual = [
                row
                for row in candidates
                if row.get("context_before_hash") == expected.get("context_before_hash")
                and row.get("context_after_hash") == expected.get("context_after_hash")
            ]
            candidates = contextual if contextual else candidates
        if len(candidates) == 1:
            matched = candidates[0]
            matches[new_order] = matched
            unused.remove(matched)
        elif len(candidates) > 1:
            ambiguous.append(new_order)

    missing = [index for index in range(1, len(expected_statements) + 1) if index not in matches]
    return matches, ambiguous, unused
