import hashlib
import json
import logging
import math
import os
import random
import re
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

import numpy as np
import soundfile as sf
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from kokoro import KModel, KPipeline
from pydantic import BaseModel
from starlette.datastructures import MutableHeaders

from config import (
    ABYSSAL_FFT_HOP,
    ABYSSAL_FFT_SIZE,
    ABYSSAL_FORMANT_LIFT,
    ABYSSAL_FORWARD_SEED_OFFSET,
    ABYSSAL_MINIMUM_FRAME_WEIGHT,
    ABYSSAL_REVERSE_OFFSET_SECONDS,
    ABYSSAL_REVERSE_SEED_OFFSET,
    ABYSSAL_UNKNOWN_FORWARD_GAIN,
    ABYSSAL_UNKNOWN_GAIN_FACTOR,
    ABYSSAL_UNKNOWN_REVERSE_GAIN,
    ABYSSAL_UNDERSTOOD_WHISPER_GAIN,
    ABYSSAL_WHISPER_NORMALIZATION_PEAK,
    BLOG_AUDIO_ROOT,
    ACTIVE_AUDIO_PADDING_SECONDS,
    ACTIVE_AUDIO_THRESHOLD_FLOOR,
    ACTIVE_AUDIO_THRESHOLD_RATIO,
    ACTIVE_AUDIO_WINDOW_SECONDS,
    AUDIO_FRAGMENT_FADE_MS,
    CACHE_DIRNAME,
    CACHE_VERSION,
    CELESTIAL_BELL_ATTACK_SECONDS,
    CELESTIAL_BELL_BLEND,
    CELESTIAL_BELL_DECAY_SECONDS,
    CELESTIAL_BELL_PARTIALS,
    CELESTIAL_CONTOURS,
    CELESTIAL_DURATION_SECONDS,
    CELESTIAL_GONG_ATTACK_SECONDS,
    CELESTIAL_GONG_BLEND,
    CELESTIAL_GONG_DECAY_SECONDS,
    CELESTIAL_GONG_PARTIALS,
    CELESTIAL_NORMALIZATION_PEAK,
    CELESTIAL_PITCHES_HZ,
    CELESTIAL_SHIMMER_BASE,
    CELESTIAL_SHIMMER_DEPTH,
    CELESTIAL_SHIMMER_FREQUENCY_HZ,
    CELESTIAL_UNKNOWN_GAIN_FACTOR,
    EMPTY_AUDIO_SECONDS,
    KOKORO_LANGUAGE_CODE,
    KOKORO_LEXICON_OVERRIDES,
    KOKORO_LOAD_MODEL,
    KOKORO_LOAD_TRANSFORMERS,
    KOKORO_REPO_ID,
    LAYERONE_CHOP_BASE_GAIN,
    LAYERONE_CHOP_DEPTH,
    LAYERONE_CHOP_FREQUENCY_HZ,
    LAYERONE_ECHO_A_DELAY_SECONDS,
    LAYERONE_ECHO_A_GAIN,
    LAYERONE_ECHO_B_DELAY_SECONDS,
    LAYERONE_ECHO_B_GAIN,
    LAYERONE_ENVELOPE_DIPS,
    LAYERONE_ENVELOPE_EDGE_SECONDS,
    LAYERONE_FIRST_FRAGMENT_MAX_SECONDS,
    LAYERONE_FIRST_FRAGMENT_MIN_SECONDS,
    LAYERONE_FIRST_FRAGMENT_POSITION,
    LAYERONE_FIRST_FRAGMENT_SPAN_DIVISOR,
    LAYERONE_HOLD_STRIDE,
    LAYERONE_MIX_WEIGHTS,
    LAYERONE_PEAK_LIMIT,
    LAYERONE_QUANTIZATION_LEVELS,
    LAYERONE_RING_FREQUENCY_HZ,
    LAYERONE_SECOND_FRAGMENT_MAX_SECONDS,
    LAYERONE_SECOND_FRAGMENT_MIN_SECONDS,
    LAYERONE_SECOND_FRAGMENT_POSITION,
    LAYERONE_SECOND_FRAGMENT_SPAN_DIVISOR,
    LOCK_TIMEOUT,
    LORE_AUDIO_ROOT,
    MAX_CHUNK_CHARS,
    MAX_WORKERS,
    MAX_TTS_CACHE_BYTES,
    MIN_PLAYABLE_CHUNKS,
    MODEL_DEVICE,
    MODEL_SYNTHESIS_SPEED,
    NORMALIZATION_EPSILON,
    PAN_DRIFT_EXTENT,
    PAN_DRIFT_HOP_SECONDS,
    PARAGRAPH_GAP_MS,
    PARAGRAPH_GAP_SAMPLES,
    SAMPLE_RATE,
    SPEECH_NORMALIZATION_PEAK,
    SYNTHESIS_SPEED,
    SYNTHESIS_SPLIT_PATTERN,
    TARGET_CHUNK_CHARS,
    TTS_DIR,
    VOICE,
)

from narration import (
    NarrationPackage,
    NarrationValidationError,
    statement_ranges as _narration_statement_ranges,
    validate_narration_package,
)

logger = logging.getLogger(__name__)

VALID_TYPES = {"blog", "lore"}
CONTENT_HASH_RE = re.compile(r"^[a-f0-9]{64}$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$", flags=re.IGNORECASE)
VERSION_DIR_RE = re.compile(r"^cache-v\d+(?:-\d+)*$")
SAFE_STATUS_ERRORS = {
    "Prerecorded narration assembly failed",
    "Speech synthesis failed",
}
# The public TTS protocol uses JavaScript String/DOM offsets, not Python str
# indices. UTF-16 code units preserve the frontend's DOM Range mapping.
OFFSET_UNIT = "utf16_code_units"

active_locks: dict[str, tuple[str, float]] = {}
generation_status: dict[str, dict[str, Any]] = {}
state_lock = threading.Lock()
model: KModel | None = None
pipeline: KPipeline | None = None
voice_pack = None
executor = ThreadPoolExecutor(max_workers=MAX_WORKERS)
model_load_lock = threading.Lock()


class SpeechParagraph(BaseModel):
    start: int
    end: int
    kind: Literal["prose", "layerone"]


class SpeechLanguageSpan(BaseModel):
    start: int
    end: int
    language: Literal["celestial", "abyssal"]
    understood: bool


class SpeechDocument(BaseModel):
    text: str
    offset_unit: Literal["utf16_code_units"]
    paragraphs: list[SpeechParagraph]
    language_spans: list[SpeechLanguageSpan]


class GenerateRequest(BaseModel):
    document: SpeechDocument
    slug: str
    type: str
    content_hash: str | None = None
    cache_version: str | None = None


class RangeFileResponse(FileResponse):
    async def __call__(self, scope, receive, send):
        async def send_with_range_headers(message):
            if message["type"] == "http.response.start" and message["status"] == 416:
                message = dict(message)
                headers = MutableHeaders(raw=list(message["headers"]))
                headers["accept-ranges"] = "bytes"
                headers["cache-control"] = "no-store"
                message["headers"] = headers.raw
            await send(message)

        await super().__call__(scope, receive, send_with_range_headers)


def _validate_type_and_slug(type_: str, slug: str) -> None:
    if type_ not in VALID_TYPES:
        raise HTTPException(
            status_code=400, detail='Invalid type, expected "blog" or "lore"'
        )
    if not SLUG_RE.fullmatch(slug):
        raise HTTPException(status_code=400, detail="Invalid slug")


def _validate_identity(content_hash: str | None, cache_version: str | None) -> None:
    if not isinstance(content_hash, str) or not CONTENT_HASH_RE.fullmatch(content_hash):
        raise HTTPException(status_code=400, detail="Invalid or missing content hash")
    if cache_version != CACHE_VERSION:
        raise HTTPException(
            status_code=409,
            detail=f"Unsupported TTS cache version; expected {CACHE_VERSION}",
        )


def _document_hash_input(document: SpeechDocument) -> str:
    paragraph_identity = "\n".join(
        f"{paragraph.start}:{paragraph.end}:{paragraph.kind}"
        for paragraph in document.paragraphs
    )
    language_identity = "\n".join(
        f"{span.start}:{span.end}:{span.language}:{'understood' if span.understood else 'unknown'}"
        for span in document.language_spans
    )
    return f"tts-document-v2\n{document.text}\n{paragraph_identity}\n{language_identity}"


def _calculate_document_hash(document: SpeechDocument) -> str:
    return hashlib.sha256(_document_hash_input(document).encode("utf-8")).hexdigest()


class Utf16OffsetMap:
    """Translate validated protocol offsets to Python code-point indices."""

    def __init__(self, text: str):
        self.codepoint_to_utf16 = [0]
        utf16_offset = 0
        for character in text:
            utf16_offset += 2 if ord(character) > 0xFFFF else 1
            self.codepoint_to_utf16.append(utf16_offset)
        self.utf16_to_codepoint = {
            offset: index for index, offset in enumerate(self.codepoint_to_utf16)
        }

    @property
    def utf16_length(self) -> int:
        return self.codepoint_to_utf16[-1]

    def to_codepoint(self, utf16_offset: int) -> int | None:
        return self.utf16_to_codepoint.get(utf16_offset)

    def to_utf16(self, codepoint_offset: int) -> int:
        return self.codepoint_to_utf16[codepoint_offset]


def _validate_document(document: SpeechDocument, content_hash: str) -> None:
    text = document.text
    if not text or text != text.strip() or re.search(r"\s", text.replace(" ", "")):
        raise HTTPException(status_code=400, detail="Speech text is not canonical")
    if "  " in text:
        raise HTTPException(
            status_code=400, detail="Speech text contains repeated spaces"
        )
    if not document.paragraphs:
        raise HTTPException(status_code=400, detail="No readable text to synthesize")

    offsets = Utf16OffsetMap(text)
    expected_start = 0
    for index, paragraph in enumerate(document.paragraphs):
        if paragraph.start != expected_start or paragraph.end <= paragraph.start:
            raise HTTPException(status_code=400, detail="Invalid paragraph offsets")
        start = offsets.to_codepoint(paragraph.start)
        end = offsets.to_codepoint(paragraph.end)
        if start is None or end is None:
            raise HTTPException(
                status_code=400,
                detail="Paragraph offsets must align to UTF-16 code-point boundaries",
            )
        if index > 0 and text[start - 1] != " ":
            raise HTTPException(
                status_code=400, detail="Paragraphs must be separated by one space"
            )
        if paragraph.end > offsets.utf16_length:
            raise HTTPException(
                status_code=400, detail="Paragraph offset exceeds text length"
            )
        paragraph_text = text[start:end]
        if paragraph_text != paragraph_text.strip():
            raise HTTPException(
                status_code=400, detail="Paragraph text is not canonical"
            )
        expected_start = paragraph.end + (
            1 if index < len(document.paragraphs) - 1 else 0
        )

    if document.paragraphs[-1].end != offsets.utf16_length:
        raise HTTPException(
            status_code=400, detail="Paragraph offsets do not cover speech text"
        )
    previous_language_end = 0
    for span in document.language_spans:
        if span.start < previous_language_end or span.end <= span.start:
            raise HTTPException(status_code=400, detail="Invalid language span offsets")
        start = offsets.to_codepoint(span.start)
        end = offsets.to_codepoint(span.end)
        if start is None or end is None:
            raise HTTPException(
                status_code=400,
                detail="Language span offsets must align to UTF-16 code-point boundaries",
            )
        if not any(paragraph.start <= span.start and span.end <= paragraph.end for paragraph in document.paragraphs):
            raise HTTPException(
                status_code=400, detail="Language spans must be contained in one paragraph"
            )
        previous_language_end = span.end
    if _calculate_document_hash(document) != content_hash:
        raise HTTPException(
            status_code=409, detail="Content hash does not match speech document"
        )


def _version_root() -> Path:
    return _confined_cache_path(TTS_DIR / CACHE_DIRNAME)


def _cache_base() -> Path:
    """Return the canonical cache root used for containment checks."""
    return Path(os.path.realpath(os.fspath(TTS_DIR)))


def _confined_cache_path(path: Path) -> Path:
    """Normalize a cache path and reject traversal or symlink escapes."""
    cache_base = os.path.realpath(os.fspath(TTS_DIR))
    cache_prefix = f"{cache_base}{os.sep}"
    candidate = os.path.realpath(os.fspath(path))
    if not candidate.startswith(cache_prefix):
        raise ValueError("TTS cache path escapes the cache root")
    return Path(candidate)


def _confined_cache_entry(path: Path) -> Path:
    """Validate a cache entry path without following its final symlink."""
    cache_base = os.path.realpath(os.fspath(TTS_DIR))
    cache_prefix = f"{cache_base}{os.sep}"
    candidate = os.path.abspath(os.fspath(path))
    if not candidate.startswith(cache_prefix):
        raise ValueError("TTS cache path escapes the cache root")

    actual_parent = os.path.realpath(os.path.dirname(candidate))
    if actual_parent != cache_base and not actual_parent.startswith(cache_prefix):
        raise ValueError("TTS cache parent escapes the cache root")
    return Path(candidate)


def _validate_cache_components(type_: str, slug: str, content_hash: str) -> None:
    if type_ not in VALID_TYPES:
        raise ValueError("Invalid TTS cache type")
    if not SLUG_RE.fullmatch(slug):
        raise ValueError("Invalid TTS cache slug")
    if not CONTENT_HASH_RE.fullmatch(content_hash):
        raise ValueError("Invalid TTS cache content hash")


def _slug_root(type_: str, slug: str) -> Path:
    if type_ not in VALID_TYPES:
        raise ValueError("Invalid TTS cache type")
    if not SLUG_RE.fullmatch(slug):
        raise ValueError("Invalid TTS cache slug")
    return _confined_cache_path(_version_root() / type_ / slug)


def _cache_root(type_: str, slug: str, content_hash: str) -> Path:
    _validate_cache_components(type_, slug, content_hash)
    return _confined_cache_path(_slug_root(type_, slug) / content_hash)


def _cache_path(type_: str, slug: str, content_hash: str) -> Path:
    return _confined_cache_path(
        _cache_root(type_, slug, content_hash) / "audio.wav"
    )


def _audio_path_from_manifest(
    type_: str, slug: str, content_hash: str, manifest: dict[str, Any] | None
) -> Path:
    audio_file = (manifest or {}).get("audio_file", "audio.wav")
    if audio_file not in {"audio.wav", "audio.flac"}:
        raise ValueError("Invalid cached TTS audio filename")
    return _confined_cache_path(_cache_root(type_, slug, content_hash) / audio_file)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _calculate_package_hash(manifest: dict[str, Any]) -> str:
    payload = dict(manifest)
    payload.pop("package_hash", None)
    canonical = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    audio_hash = str(payload.get("audio_sha256", ""))
    return hashlib.sha256(
        b"tts-playback-package-v1\n" + audio_hash.encode("ascii") + b"\n" + canonical
    ).hexdigest()


def _finalize_manifest(
    type_: str, slug: str, content_hash: str, manifest: dict[str, Any]
) -> dict[str, Any]:
    audio_path = _audio_path_from_manifest(type_, slug, content_hash, manifest)
    manifest["audio_sha256"] = _sha256_file(audio_path)
    manifest["package_hash"] = _calculate_package_hash(manifest)
    _atomic_json_write(_manifest_path(type_, slug, content_hash), manifest)
    if _cache_entry_size(_cache_root(type_, slug, content_hash)) > MAX_TTS_CACHE_BYTES:
        raise ValueError("Finalized TTS package exceeds the temporary storage limit")
    _evict_tts_cache()
    return manifest


def _atomic_audio_write(
    path: Path,
    audio: np.ndarray,
    sample_rate: int,
    audio_format: str,
    subtype: str,
) -> None:
    confined_path = _confined_cache_path(path)
    confined_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = _confined_cache_path(
        confined_path.with_name(f".{confined_path.name}.{threading.get_ident()}.tmp")
    )
    try:
        sf.write(
            str(temporary), audio, sample_rate, format=audio_format, subtype=subtype
        )
        temporary.replace(confined_path)
    finally:
        temporary.unlink(missing_ok=True)


def _chunks_dir(type_: str, slug: str, content_hash: str) -> Path:
    return _confined_cache_path(_cache_root(type_, slug, content_hash) / "chunks")


def _chunk_path(type_: str, slug: str, content_hash: str, index: int) -> Path:
    if not isinstance(index, int) or isinstance(index, bool) or index < 0:
        raise ValueError("Invalid TTS chunk index")
    return _confined_cache_path(
        _chunks_dir(type_, slug, content_hash) / f"{index:04d}.wav"
    )


def _status_path(type_: str, slug: str, content_hash: str) -> Path:
    return _confined_cache_path(
        _cache_root(type_, slug, content_hash) / "status.json"
    )


def _manifest_path(type_: str, slug: str, content_hash: str) -> Path:
    return _confined_cache_path(
        _cache_root(type_, slug, content_hash) / "manifest.json"
    )


def _slug_lock_key(type_: str, slug: str) -> str:
    return f"{type_}:{slug}"


def _status_key(type_: str, slug: str, content_hash: str) -> str:
    return f"{type_}:{slug}:{content_hash}"


def _is_locked(type_: str, slug: str, content_hash: str) -> bool:
    key = _slug_lock_key(type_, slug)
    now = time.time()
    with state_lock:
        active = active_locks.get(key)
        if active is None:
            return False
        active_hash, locked_at = active
        if now - locked_at > LOCK_TIMEOUT:
            active_locks.pop(key, None)
            return False
        return active_hash == content_hash


def _acquire_lock(type_: str, slug: str, content_hash: str) -> bool:
    key = _slug_lock_key(type_, slug)
    now = time.time()
    with state_lock:
        active = active_locks.get(key)
        if active is not None and now - active[1] <= LOCK_TIMEOUT:
            return False
        active_locks[key] = (content_hash, now)
        return True


def _release_lock(type_: str, slug: str, content_hash: str) -> None:
    key = _slug_lock_key(type_, slug)
    with state_lock:
        active = active_locks.get(key)
        if active is not None and active[0] == content_hash:
            active_locks.pop(key, None)


def _safe_remove(path: Path, expected_parent: Path) -> None:
    cache_base = _cache_base()
    confined_parent = (
        cache_base
        if expected_parent == cache_base
        else _confined_cache_path(expected_parent)
    )
    lexical_path = _confined_cache_entry(path)
    actual_parent = Path(os.path.realpath(os.fspath(lexical_path.parent)))
    if actual_parent != confined_parent:
        return
    if lexical_path.is_symlink():
        lexical_path.unlink(missing_ok=True)
        return
    confined_path = _confined_cache_path(lexical_path)
    if not confined_path.exists():
        return
    if confined_path.is_file():
        confined_path.unlink(missing_ok=True)
        return
    if confined_path.is_dir():
        shutil.rmtree(confined_path)


def _cleanup_cache_versions() -> None:
    cache_base = _cache_base()
    cache_base.mkdir(parents=True, exist_ok=True)
    for child in cache_base.iterdir():
        if child.name in VALID_TYPES or (
            VERSION_DIR_RE.fullmatch(child.name) and child.name != CACHE_DIRNAME
        ):
            _safe_remove(child, cache_base)


def _cache_entry_size(path: Path) -> int:
    total = 0
    for parent, directories, files in os.walk(path, followlinks=False):
        parent_path = Path(parent)
        directories[:] = [
            name for name in directories if not (parent_path / name).is_symlink()
        ]
        for name in files:
            child = parent_path / name
            if child.is_symlink():
                continue
            try:
                total += child.stat().st_size
            except OSError:
                continue
    return total


def _evict_tts_cache() -> None:
    """Bound temporary audio storage by evicting least-recently-used entries."""
    version_root = _version_root()
    if not version_root.is_dir():
        return
    with state_lock:
        protected = {
            (key.split(":", 1)[0], key.split(":", 1)[1], active[0])
            for key, active in active_locks.items()
            if ":" in key and time.time() - active[1] <= LOCK_TIMEOUT
        }
    entries: list[tuple[int, int, Path, tuple[str, str, str]]] = []
    total_size = 0
    for type_ in VALID_TYPES:
        type_root = version_root / type_
        if not type_root.is_dir() or type_root.is_symlink():
            continue
        for slug_root in type_root.iterdir():
            if not slug_root.is_dir() or slug_root.is_symlink() or not SLUG_RE.fullmatch(slug_root.name):
                continue
            for entry in slug_root.iterdir():
                if not entry.is_dir() or entry.is_symlink() or not CONTENT_HASH_RE.fullmatch(entry.name):
                    continue
                key = (type_, slug_root.name, entry.name)
                size = _cache_entry_size(entry)
                total_size += size
                try:
                    accessed = entry.stat().st_atime_ns
                except OSError:
                    accessed = 0
                entries.append((accessed, size, entry, key))

    if total_size <= MAX_TTS_CACHE_BYTES:
        return
    for _, size, path, key in sorted(entries, key=lambda item: item[0]):
        if key in protected:
            continue
        _safe_remove(path, path.parent)
        total_size -= size
        if total_size <= MAX_TTS_CACHE_BYTES:
            break


def _touch_cache_entry(type_: str, slug: str, content_hash: str) -> None:
    try:
        root = _cache_root(type_, slug, content_hash)
        if root.is_dir():
            os.utime(root, None)
    except (OSError, ValueError):
        return


def _delete_stale_hashes(type_: str, slug: str, content_hash: str) -> None:
    slug_root = _slug_root(type_, slug)
    if not slug_root.is_dir():
        return
    for child in slug_root.iterdir():
        if child.name != content_hash and CONTENT_HASH_RE.fullmatch(child.name):
            _safe_remove(child, slug_root)


def _reset_outputs(type_: str, slug: str, content_hash: str) -> None:
    cache_root = _cache_root(type_, slug, content_hash)
    if cache_root.exists():
        _safe_remove(cache_root, cache_root.parent)
    with state_lock:
        generation_status.pop(_status_key(type_, slug, content_hash), None)


def _atomic_json_write(path: Path, payload: dict[str, Any]) -> None:
    confined_path = _confined_cache_path(path)
    confined_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = _confined_cache_path(
        confined_path.with_suffix(f"{confined_path.suffix}.tmp")
    )
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    temporary.replace(confined_path)


def _read_json(path: Path) -> dict[str, Any] | None:
    confined_path = _confined_cache_path(path)
    if not confined_path.exists():
        return None
    try:
        payload = json.loads(confined_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def _default_status(content_hash: str) -> dict[str, Any]:
    return {
        "status": "not_generated",
        "generated_chunks": 0,
        "total_chunks": 0,
        "playable": False,
        "cache_version": CACHE_VERSION,
        "content_hash": content_hash,
    }


def _normalize_status(payload: dict[str, Any], content_hash: str) -> dict[str, Any]:
    status = payload.get("status", "not_generated")
    if status not in {"not_generated", "generating", "ready"}:
        status = "not_generated"

    total_chunks = max(0, int(payload.get("total_chunks", 0) or 0))
    generated_chunks = max(0, int(payload.get("generated_chunks", 0) or 0))
    generated_chunks = min(generated_chunks, total_chunks) if total_chunks else 0
    playable = bool(payload.get("playable", False))
    if status == "ready":
        generated_chunks = total_chunks
        playable = True

    normalized: dict[str, Any] = {
        "status": status,
        "generated_chunks": generated_chunks,
        "total_chunks": total_chunks,
        "playable": playable,
        "cache_version": CACHE_VERSION,
        "content_hash": content_hash,
    }
    package_hash = payload.get("package_hash")
    if isinstance(package_hash, str) and CONTENT_HASH_RE.fullmatch(package_hash):
        normalized["package_hash"] = package_hash
    audio_source = payload.get("audio_source")
    if audio_source in {"generated", "prerecorded"}:
        normalized["audio_source"] = audio_source
    error = payload.get("error")
    if isinstance(error, str) and error:
        normalized["error"] = (
            error if error in SAFE_STATUS_ERRORS else "Narration generation failed"
        )
    return normalized


def _write_status(
    type_: str, slug: str, content_hash: str, payload: dict[str, Any]
) -> dict[str, Any]:
    normalized = _normalize_status(payload, content_hash)
    _atomic_json_write(_status_path(type_, slug, content_hash), normalized)
    with state_lock:
        generation_status[_status_key(type_, slug, content_hash)] = normalized
    return normalized


def _read_status(type_: str, slug: str, content_hash: str) -> dict[str, Any] | None:
    key = _status_key(type_, slug, content_hash)
    with state_lock:
        cached = generation_status.get(key)
    if cached is not None:
        return dict(cached)

    payload = _read_json(_status_path(type_, slug, content_hash))
    if payload is None:
        return None
    normalized = _normalize_status(payload, content_hash)
    with state_lock:
        generation_status[key] = normalized
    return normalized


def _with_manifest(
    type_: str, slug: str, content_hash: str, status: dict[str, Any]
) -> dict[str, Any]:
    result = dict(status)
    manifest = _read_json(_manifest_path(type_, slug, content_hash))
    if manifest is not None:
        result["manifest"] = manifest
    return result


def _chunk_file_count(type_: str, slug: str, content_hash: str) -> int:
    chunk_dir = _chunks_dir(type_, slug, content_hash)
    if not chunk_dir.exists():
        return 0
    return sum(1 for _ in chunk_dir.glob("*.wav"))


def _manifest_chunk_count(manifest: dict[str, Any] | None) -> int:
    chunks = (manifest or {}).get("chunks")
    return len(chunks) if isinstance(chunks, list) else 0


def _current_status(type_: str, slug: str, content_hash: str) -> dict[str, Any]:
    status = _read_status(type_, slug, content_hash)
    manifest = _read_json(_manifest_path(type_, slug, content_hash))
    audio_path = _audio_path_from_manifest(type_, slug, content_hash, manifest)
    cache_exists = audio_path.exists()
    manifest_package_hash = (manifest or {}).get("package_hash")
    cache_finalized = (
        cache_exists
        and (manifest or {}).get("content_hash") == content_hash
        and isinstance(manifest_package_hash, str)
        and CONTENT_HASH_RE.fullmatch(manifest_package_hash) is not None
        and manifest_package_hash == _calculate_package_hash(manifest or {})
    )
    locked = _is_locked(type_, slug, content_hash)

    if status is None:
        if cache_finalized:
            total = _manifest_chunk_count(manifest) or _chunk_file_count(
                type_, slug, content_hash
            )
            status = _write_status(
                type_,
                slug,
                content_hash,
                {
                    "status": "ready",
                    "generated_chunks": total,
                    "total_chunks": total,
                    "playable": True,
                    "package_hash": manifest_package_hash,
                    "audio_source": (manifest or {}).get("source"),
                },
            )
            return _with_manifest(type_, slug, content_hash, status)
        if locked:
            return _with_manifest(
                type_,
                slug,
                content_hash,
                {
                    **_default_status(content_hash),
                    "status": "generating",
                },
            )
        return _default_status(content_hash)

    if cache_finalized and status["status"] != "ready":
        total = int(
            status.get("total_chunks", 0)
            or _manifest_chunk_count(manifest)
            or _chunk_file_count(type_, slug, content_hash)
        )
        status = _write_status(
            type_,
            slug,
            content_hash,
            {
                **status,
                "status": "ready",
                "generated_chunks": total,
                "total_chunks": total,
                "playable": True,
            },
        )
    elif locked:
        generated = int(status.get("generated_chunks", 0) or 0)
        status = _normalize_status(
            {
                **status,
                "status": "generating",
                "playable": generated >= MIN_PLAYABLE_CHUNKS,
            },
            content_hash,
        )
    elif status["status"] == "ready" and (
        not cache_finalized
        or not status.get("package_hash")
        or status.get("package_hash") != manifest_package_hash
    ):
        status = _default_status(content_hash)

    if cache_exists:
        _touch_cache_entry(type_, slug, content_hash)
    return _with_manifest(type_, slug, content_hash, status)


def _statement_ranges(document: SpeechDocument) -> list[dict[str, Any]]:
    return _narration_statement_ranges(document.model_dump(), MAX_CHUNK_CHARS)


def _chunk_plans(statements: list[dict[str, Any]]) -> list[dict[str, Any]]:
    plans: list[dict[str, Any]] = []
    current: list[dict[str, Any]] = []

    def flush() -> None:
        if not current:
            return
        plans.append(
            {
                "index": len(plans),
                "start": current[0]["start"],
                "end": current[-1]["end"],
                "statements": list(current),
            }
        )
        current.clear()

    for statement in statements:
        if current and statement["end"] - current[0]["start"] > MAX_CHUNK_CHARS:
            flush()
        current.append(statement)
        if current[-1]["end"] - current[0]["start"] >= TARGET_CHUNK_CHARS:
            flush()
    flush()
    return plans


def _initial_manifest(
    document: SpeechDocument, content_hash: str, plans: list[dict[str, Any]]
) -> dict[str, Any]:
    offsets = Utf16OffsetMap(document.text)
    return {
        "cache_version": CACHE_VERSION,
        "content_hash": content_hash,
        "offset_unit": OFFSET_UNIT,
        "text_length": offsets.utf16_length,
        "paragraphs": [paragraph.model_dump() for paragraph in document.paragraphs],
        "paragraph_gap_ms": PARAGRAPH_GAP_MS,
        "duration_ms": 0,
        "source": "generated",
        "audio_file": "audio.wav",
        "audio_media_type": "audio/wav",
        "sample_rate": SAMPLE_RATE,
        "channels": 2,
        "subtype": "PCM_16",
        "non_speech_intervals": [],
        "chunks": [
            {
                "index": plan["index"],
                "start": offsets.to_utf16(plan["start"]),
                "end": offsets.to_utf16(plan["end"]),
                "generated": False,
            }
            for plan in plans
        ],
        "statements": [],
    }


def _expected_narration_statements(
    document: SpeechDocument, statements: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    offsets = Utf16OffsetMap(document.text)
    expected: list[dict[str, Any]] = []
    for index, statement in enumerate(statements):
        text = document.text[statement["start"] : statement["end"]]
        previous_text = (
            document.text[statements[index - 1]["start"] : statements[index - 1]["end"]]
            if index > 0
            else ""
        )
        next_text = (
            document.text[statements[index + 1]["start"] : statements[index + 1]["end"]]
            if index + 1 < len(statements)
            else ""
        )
        expected.append(
            {
                "start": offsets.to_utf16(statement["start"]),
                "end": offsets.to_utf16(statement["end"]),
                "paragraph": int(statement["paragraph"]),
                "kind": statement["kind"],
                "language": statement.get("language"),
                "understood": bool(statement.get("understood", False)),
                "text": text,
                "context_before_hash": hashlib.sha256(previous_text.encode("utf-8")).hexdigest()
                if previous_text
                else None,
                "context_after_hash": hashlib.sha256(next_text.encode("utf-8")).hexdigest()
                if next_text
                else None,
            }
        )
    return expected


def _narration_package_path(type_: str, slug: str) -> Path:
    root = BLOG_AUDIO_ROOT if type_ == "blog" else LORE_AUDIO_ROOT
    return root / slug


def _discover_narration_package(
    type_: str,
    slug: str,
    document: SpeechDocument,
    content_hash: str,
    statements: list[dict[str, Any]],
) -> tuple[NarrationPackage | None, dict[str, Any] | None]:
    package_path = _narration_package_path(type_, slug)
    if not package_path.exists() and not package_path.is_symlink():
        return None, None
    try:
        if package_path.is_symlink():
            raise NarrationValidationError(["Narration package directory cannot be a symlink"])
        package = validate_narration_package(
            package_path,
            content_hash,
            _expected_narration_statements(document, statements),
        )
        return package, None
    except NarrationValidationError as error:
        return None, {"valid": False, "errors": error.errors}
    except (OSError, ValueError):
        logger.exception("Could not read prerecorded narration package")
        return None, {
            "valid": False,
            "errors": ["Narration package could not be read"],
        }


def _append_non_speech(
    intervals: list[dict[str, Any]], start_sample: int, end_sample: int, sample_rate: int, kind: str
) -> None:
    if end_sample <= start_sample:
        return
    intervals.append(
        {
            "start_ms": round(start_sample * 1000 / sample_rate, 3),
            "end_ms": round(end_sample * 1000 / sample_rate, 3),
            "kind": kind,
        }
    )


def _assemble_prerecorded_worker(
    type_: str,
    slug: str,
    content_hash: str,
    document: SpeechDocument,
    package: NarrationPackage,
) -> None:
    status_key = _status_key(type_, slug, content_hash)
    try:
        assembled = np.zeros((0, package.channels), dtype=np.int32)
        statement_timings: dict[int, dict[str, int]] = {}
        interval_rows: list[tuple[int, int, str, int | None]] = []
        prior_segment: NarrationSegment | None = None
        prior_timing_key: tuple[str, int] | None = None

        for segment in package.segments:
            data, sample_rate = sf.read(
                str(segment.path), dtype="int32", always_2d=True
            )
            if int(sample_rate) != package.sample_rate or data.shape[1] != package.channels:
                raise ValueError(f"Audio format changed while reading {segment.path.name}")
            overlap_samples = 0
            if prior_segment is not None:
                overlap_samples = round(
                    package.sample_rate
                    * int(prior_segment.entry.get("transition_after_ms", 0))
                    / 1000
                )
                if overlap_samples > min(prior_segment.frames, len(data)):
                    raise ValueError(
                        f"Transition after {prior_segment.path.name} exceeds an adjacent recording"
                    )
            if overlap_samples:
                transition_start = len(assembled) - overlap_samples
                if prior_timing_key is not None:
                    kind, key = prior_timing_key
                    if kind == "statement":
                        statement_timings[key]["end"] = transition_start
                    else:
                        for interval_index in range(len(interval_rows) - 1, -1, -1):
                            row = interval_rows[interval_index]
                            if row[3] == key:
                                interval_rows[interval_index] = (
                                    row[0],
                                    transition_start,
                                    row[2],
                                    row[3],
                                )
                                break
                fade = np.linspace(0.0, 1.0, overlap_samples, dtype=np.float64)[:, None]
                mixed = np.rint(
                    assembled[-overlap_samples:].astype(np.float64) * (1.0 - fade)
                    + data[:overlap_samples].astype(np.float64) * fade
                ).astype(np.int32)
                assembled = np.concatenate((assembled[:-overlap_samples], mixed, data[overlap_samples:]))
                segment_start = transition_start
            else:
                segment_start = len(assembled)
                assembled = np.concatenate((assembled, data))
            segment_end = segment_start + len(data)

            statement_order = segment.entry.get("statement_order")
            if isinstance(statement_order, int):
                statement_timings[statement_order] = {
                    "start": segment_start,
                    "end": segment_end,
                }
                prior_timing_key = ("statement", statement_order)
            else:
                interval_kind = str(segment.entry["kind"])
                interval_rows.append((segment_start, segment_end, interval_kind, segment.entry.get("order")))
                prior_timing_key = ("interlude", int(segment.entry["order"]))

            pause_ms = int(segment.entry.get("pause_after_ms", 0))
            if pause_ms:
                pause_start = len(assembled)
                pause_samples = round(package.sample_rate * pause_ms / 1000)
                assembled = np.concatenate(
                    (assembled, np.zeros((pause_samples, package.channels), dtype=np.int32))
                )
                interval_rows.append((pause_start, len(assembled), "pause", None))
            prior_segment = segment

        offsets = Utf16OffsetMap(document.text)
        source_statements = _statement_ranges(document)
        timed_statements = []
        for index, statement in enumerate(source_statements, start=1):
            timing = statement_timings.get(index)
            if timing is None or timing["end"] < timing["start"]:
                raise ValueError(f"Statement {index} is missing valid audio timing")
            timed_statements.append(
                {
                    "start": offsets.to_utf16(statement["start"]),
                    "end": offsets.to_utf16(statement["end"]),
                    "paragraph": statement["paragraph"],
                    "chunk": 0,
                    "start_ms": round(timing["start"] * 1000 / package.sample_rate, 3),
                    "end_ms": round(timing["end"] * 1000 / package.sample_rate, 3),
                    **(
                        {
                            "language": statement["language"],
                            "understood": statement["understood"],
                        }
                        if statement.get("language")
                        else {}
                    ),
                }
            )

        non_speech_intervals: list[dict[str, Any]] = []
        for start, end, kind, _ in interval_rows:
            _append_non_speech(non_speech_intervals, start, end, package.sample_rate, kind)
        non_speech_intervals.sort(key=lambda interval: (interval["start_ms"], interval["end_ms"]))

        cache_root = _cache_root(type_, slug, content_hash)
        cache_root.mkdir(parents=True, exist_ok=True)
        manifest: dict[str, Any] = {
            "cache_version": CACHE_VERSION,
            "content_hash": content_hash,
            "offset_unit": OFFSET_UNIT,
            "text_length": offsets.utf16_length,
            "paragraphs": [paragraph.model_dump() for paragraph in document.paragraphs],
            "paragraph_gap_ms": 0,
            "duration_ms": round(len(assembled) * 1000 / package.sample_rate, 3),
            "source": "prerecorded",
            "source_fingerprint": package.source_fingerprint,
            "source_document_hash": package.manifest.get("document_hash"),
            "audio_file": "audio.flac",
            "audio_media_type": "audio/flac",
            "sample_rate": package.sample_rate,
            "channels": package.channels,
            "subtype": package.subtype,
            "chunks": [
                {
                    "index": 0,
                    "start": 0,
                    "end": offsets.utf16_length,
                    "generated": True,
                    "start_ms": 0,
                    "end_ms": round(len(assembled) * 1000 / package.sample_rate, 3),
                }
            ],
            "statements": timed_statements,
            "non_speech_intervals": non_speech_intervals,
        }
        _atomic_audio_write(
            _audio_path_from_manifest(type_, slug, content_hash, manifest),
            assembled,
            package.sample_rate,
            "FLAC",
            package.subtype,
        )
        manifest = _finalize_manifest(type_, slug, content_hash, manifest)
        _write_status(
            type_,
            slug,
            content_hash,
            {
                "status": "ready",
                "generated_chunks": 1,
                "total_chunks": 1,
                "playable": True,
                "package_hash": manifest["package_hash"],
                "audio_source": "prerecorded",
            },
        )
    except Exception:
        logger.exception("Prerecorded narration assembly failed")
        _reset_outputs(type_, slug, content_hash)
        _write_status(
            type_,
            slug,
            content_hash,
            {
                "status": "not_generated",
                "generated_chunks": 0,
                "total_chunks": 0,
                "playable": False,
                "error": "Prerecorded narration assembly failed",
            },
        )
    finally:
        _release_lock(type_, slug, content_hash)
        _evict_tts_cache()
        with state_lock:
            generation_status.pop(status_key, None)


def _synthesize_statement(text: str) -> np.ndarray:
    _ensure_model_loaded()

    parts: list[np.ndarray] = []
    for _, ps, _ in pipeline(
        text,
        voice=VOICE,
        speed=SYNTHESIS_SPEED,
        split_pattern=SYNTHESIS_SPLIT_PATTERN,
    ):
        ref_s = voice_pack[len(ps) - 1]
        audio = model(ps, ref_s, MODEL_SYNTHESIS_SPEED)
        parts.append(audio.numpy().astype(np.float32, copy=False))
    if not parts:
        return np.zeros(int(SAMPLE_RATE * EMPTY_AUDIO_SECONDS), dtype=np.float32)
    return np.concatenate(parts)


def _ensure_model_loaded() -> None:
    global model, pipeline, voice_pack
    if model is not None and pipeline is not None and voice_pack is not None:
        return
    with model_load_lock:
        if model is not None and pipeline is not None and voice_pack is not None:
            return
        model = KModel().to(MODEL_DEVICE).eval()
        pipeline = KPipeline(
            lang_code=KOKORO_LANGUAGE_CODE,
            model=KOKORO_LOAD_MODEL,
            trf=KOKORO_LOAD_TRANSFORMERS,
            repo_id=KOKORO_REPO_ID,
        )
        for word, pronunciation in KOKORO_LEXICON_OVERRIDES.items():
            pipeline.g2p.lexicon.golds[word] = pronunciation
        voice_pack = pipeline.load_voice(VOICE)


def _peak_normalize(
    audio: np.ndarray, peak: float = SPEECH_NORMALIZATION_PEAK
) -> np.ndarray:
    source = np.asarray(audio, dtype=np.float32)
    maximum = float(np.max(np.abs(source))) if source.size else 0.0
    if maximum < NORMALIZATION_EPSILON:
        return source
    return (source * (peak / maximum)).astype(np.float32)


def _center_stereo(mono: np.ndarray) -> np.ndarray:
    side = np.asarray(mono, dtype=np.float32) / math.sqrt(2.0)
    return np.column_stack((side, side)).astype(np.float32)


def _stable_seed(content_hash: str, start: int, end: int) -> int:
    seed = hashlib.sha256(f"{content_hash}:{start}:{end}".encode("utf-8")).digest()
    return int.from_bytes(seed[:4], byteorder="big")


def _pan_drifting(mono: np.ndarray, seed: int, gain: float) -> np.ndarray:
    source = np.asarray(mono, dtype=np.float32)
    if source.size == 0:
        return np.zeros((0, 2), dtype=np.float32)
    rng = random.Random(seed)
    hop = round(SAMPLE_RATE * PAN_DRIFT_HOP_SECONDS)
    knot_count = source.size // hop + 2
    knots = np.asarray(
        [rng.uniform(-PAN_DRIFT_EXTENT, PAN_DRIFT_EXTENT) for _ in range(knot_count)]
    )
    sample_positions = np.arange(source.size, dtype=np.float32)
    knot_positions = sample_positions / hop
    lower = np.floor(knot_positions).astype(np.int32)
    fraction = knot_positions - lower
    fraction = fraction * fraction * (3.0 - 2.0 * fraction)
    pan = knots[lower] * (1.0 - fraction) + knots[lower + 1] * fraction
    angle = (pan + 1.0) * (math.pi / 4.0)
    scaled = source * gain
    return np.column_stack((scaled * np.cos(angle), scaled * np.sin(angle))).astype(
        np.float32
    )


def _whisperize(
    mono: np.ndarray, seed: int, formant_lift: float = ABYSSAL_FORMANT_LIFT
) -> np.ndarray:
    """Remove periodic voicing while preserving the source syllable timing."""
    source = np.asarray(mono, dtype=np.float32)
    if source.size < 2:
        return source.copy()
    source = source / max(float(np.max(np.abs(source))), NORMALIZATION_EPSILON)

    fft_size = ABYSSAL_FFT_SIZE
    hop = ABYSSAL_FFT_HOP
    half = fft_size // 2
    window = np.hanning(fft_size).astype(np.float32)
    padded = np.pad(source, (half, half + hop), mode="constant")
    output = np.zeros_like(padded, dtype=np.float64)
    weight = np.zeros_like(padded, dtype=np.float64)
    bins = np.arange(fft_size // 2 + 1, dtype=np.float64)
    rng = np.random.default_rng(seed)

    for start in range(0, len(padded) - fft_size + 1, hop):
        frame = padded[start : start + fft_size] * window
        spectrum = np.fft.rfft(frame)
        magnitude = np.abs(spectrum)
        lifted = np.interp(
            bins / formant_lift, bins, magnitude, left=0.0, right=0.0
        )
        phases = rng.uniform(-math.pi, math.pi, size=lifted.size)
        phases[0] = 0.0
        phases[-1] = 0.0
        noise_spectrum = lifted * np.exp(1j * phases)
        noise_frame = np.fft.irfft(noise_spectrum, n=fft_size)
        output[start : start + fft_size] += noise_frame * window
        weight[start : start + fft_size] += window * window

    valid = weight > ABYSSAL_MINIMUM_FRAME_WEIGHT
    output[valid] /= weight[valid]
    whisper = output[half : half + len(source)].astype(np.float32)
    return _peak_normalize(whisper, ABYSSAL_WHISPER_NORMALIZATION_PEAK)


def _add_stereo_layer(base: np.ndarray, layer: np.ndarray, offset: int = 0) -> None:
    end = min(len(base), offset + len(layer))
    if end > offset:
        base[offset:end] += layer[: end - offset]


def _whisper_mix(speech: np.ndarray, understood: bool, seed: int) -> np.ndarray:
    whisper = _whisperize(speech, seed)
    if understood:
        main = _center_stereo(_peak_normalize(speech))
        layer = _pan_drifting(
            whisper, seed + ABYSSAL_FORWARD_SEED_OFFSET, ABYSSAL_UNDERSTOOD_WHISPER_GAIN
        )
        result = np.pad(main, ((0, max(0, len(layer) - len(main))), (0, 0)))
        _add_stereo_layer(result, layer)
        return result.astype(np.float32, copy=False)

    forward = _pan_drifting(
        whisper,
        seed + ABYSSAL_FORWARD_SEED_OFFSET,
        ABYSSAL_UNKNOWN_FORWARD_GAIN * ABYSSAL_UNKNOWN_GAIN_FACTOR,
    )
    reverse = _pan_drifting(
        whisper[::-1].copy(),
        seed + ABYSSAL_REVERSE_SEED_OFFSET,
        ABYSSAL_UNKNOWN_REVERSE_GAIN * ABYSSAL_UNKNOWN_GAIN_FACTOR,
    )
    offset = round(SAMPLE_RATE * ABYSSAL_REVERSE_OFFSET_SECONDS)
    length = max(len(forward), offset + len(reverse))
    result = np.zeros((length, 2), dtype=np.float32)
    _add_stereo_layer(result, forward)
    _add_stereo_layer(result, reverse, offset)
    return result


def _celestial_bells(
    contour: str, seed: int, length_seconds: float = CELESTIAL_DURATION_SECONDS
) -> np.ndarray:
    """Generate a fixed bell-only Celestial phrase, blended from handbells and a church-bell body."""
    events = CELESTIAL_CONTOURS.get(contour, CELESTIAL_CONTOURS["statement"])
    rng = random.Random(seed)
    count = round(SAMPLE_RATE * length_seconds)
    times = np.arange(count, dtype=np.float64) / SAMPLE_RATE
    output = np.zeros(count, dtype=np.float64)

    for event_start, note_name, velocity in events:
        relative = times - event_start
        active = relative >= 0
        t = np.maximum(relative, 0.0)
        bell_envelope = (1.0 - np.exp(-t / CELESTIAL_BELL_ATTACK_SECONDS)) * np.exp(
            -t / CELESTIAL_BELL_DECAY_SECONDS
        )
        gong_envelope = (1.0 - np.exp(-t / CELESTIAL_GONG_ATTACK_SECONDS)) * np.exp(
            -t / CELESTIAL_GONG_DECAY_SECONDS
        )
        shimmer = CELESTIAL_SHIMMER_BASE + CELESTIAL_SHIMMER_DEPTH * np.sin(
            2.0 * math.pi * CELESTIAL_SHIMMER_FREQUENCY_HZ * t
        )
        fundamental = CELESTIAL_PITCHES_HZ[note_name]
        bell = np.zeros(count, dtype=np.float64)
        gong = np.zeros(count, dtype=np.float64)
        for ratio, weight in CELESTIAL_BELL_PARTIALS:
            bell += weight * np.sin(
                2.0 * math.pi * fundamental * ratio * t + rng.uniform(0, 2.0 * math.pi)
            )
        for ratio, weight in CELESTIAL_GONG_PARTIALS:
            gong += weight * np.sin(
                2.0 * math.pi * fundamental * ratio * t + rng.uniform(0, 2.0 * math.pi)
            )
        output += active * velocity * shimmer * (
            CELESTIAL_BELL_BLEND * bell_envelope * bell
            + CELESTIAL_GONG_BLEND * gong_envelope * gong
        )

    return _center_stereo(
        _peak_normalize(
            output.astype(np.float32),
            CELESTIAL_NORMALIZATION_PEAK * CELESTIAL_UNKNOWN_GAIN_FACTOR,
        )
    )


def _fade_audio_fragment(
    fragment: np.ndarray, fade_ms: int = AUDIO_FRAGMENT_FADE_MS
) -> np.ndarray:
    faded = fragment.astype(np.float32, copy=True)
    fade_samples = min(
        int(SAMPLE_RATE * fade_ms / 1000),
        faded.size // 3,
    )
    if fade_samples > 0:
        ramp = np.linspace(0.0, 1.0, fade_samples, dtype=np.float32)
        faded[:fade_samples] *= ramp
        faded[-fade_samples:] *= ramp[::-1]
    return faded


def _insert_audio_fragment(
    source: np.ndarray, position: int, fragment: np.ndarray
) -> np.ndarray:
    if fragment.size == 0:
        return source
    return np.concatenate(
        (source[:position], _fade_audio_fragment(fragment), source[position:])
    )


def _active_audio_bounds(source: np.ndarray) -> tuple[int, int]:
    if source.size == 0:
        return 0, 0
    window_size = min(
        source.size, max(1, int(SAMPLE_RATE * ACTIVE_AUDIO_WINDOW_SECONDS))
    )
    kernel = np.ones(window_size, dtype=np.float32) / window_size
    energy = np.convolve(np.abs(source), kernel, mode="same")
    threshold = max(
        ACTIVE_AUDIO_THRESHOLD_FLOOR,
        float(energy.max()) * ACTIVE_AUDIO_THRESHOLD_RATIO,
    )
    active = np.flatnonzero(energy > threshold)
    if active.size == 0:
        return 0, source.size
    padding = int(SAMPLE_RATE * ACTIVE_AUDIO_PADDING_SECONDS)
    return (
        max(0, int(active[0]) - padding),
        min(source.size, int(active[-1]) + padding),
    )


def _apply_layerone_effect(audio: np.ndarray) -> np.ndarray:
    if audio.size == 0:
        return audio.astype(np.float32, copy=True)

    source = audio.astype(np.float32, copy=False)
    held = np.repeat(source[::LAYERONE_HOLD_STRIDE], LAYERONE_HOLD_STRIDE)[: source.size]
    crushed = (
        np.round(held * LAYERONE_QUANTIZATION_LEVELS) / LAYERONE_QUANTIZATION_LEVELS
    )
    sample_positions = np.arange(source.size, dtype=np.float32) / SAMPLE_RATE
    chopped = source * (
        LAYERONE_CHOP_BASE_GAIN
        + LAYERONE_CHOP_DEPTH
        * (
            np.sin(2.0 * np.pi * LAYERONE_CHOP_FREQUENCY_HZ * sample_positions)
            >= 0.0
        )
    )
    ringed = source * np.sin(2.0 * np.pi * LAYERONE_RING_FREQUENCY_HZ * sample_positions)

    echo = np.zeros_like(source)
    delay_a = int(SAMPLE_RATE * LAYERONE_ECHO_A_DELAY_SECONDS)
    delay_b = int(SAMPLE_RATE * LAYERONE_ECHO_B_DELAY_SECONDS)
    if source.size > delay_a:
        echo[delay_a:] += LAYERONE_ECHO_A_GAIN * source[:-delay_a]
    if source.size > delay_b:
        echo[delay_b:] += LAYERONE_ECHO_B_GAIN * source[:-delay_b]

    effected = (
        LAYERONE_MIX_WEIGHTS[0] * source
        + LAYERONE_MIX_WEIGHTS[1] * crushed
        + LAYERONE_MIX_WEIGHTS[2] * chopped
        + LAYERONE_MIX_WEIGHTS[3] * echo
        + LAYERONE_MIX_WEIGHTS[4] * ringed
    )

    active_start, active_end = _active_audio_bounds(effected)
    active_span = max(1, active_end - active_start)
    first_position = active_start + int(
        active_span * LAYERONE_FIRST_FRAGMENT_POSITION
    )
    first_size = min(
        int(SAMPLE_RATE * LAYERONE_FIRST_FRAGMENT_MAX_SECONDS),
        max(
            int(SAMPLE_RATE * LAYERONE_FIRST_FRAGMENT_MIN_SECONDS),
            active_span // LAYERONE_FIRST_FRAGMENT_SPAN_DIVISOR,
        ),
    )
    first_start = max(active_start, first_position - first_size)
    effected = _insert_audio_fragment(
        effected,
        first_position,
        effected[first_start:first_position],
    )

    active_start, active_end = _active_audio_bounds(effected)
    active_span = max(1, active_end - active_start)
    second_position = active_start + int(
        active_span * LAYERONE_SECOND_FRAGMENT_POSITION
    )
    second_size = min(
        int(SAMPLE_RATE * LAYERONE_SECOND_FRAGMENT_MAX_SECONDS),
        max(
            int(SAMPLE_RATE * LAYERONE_SECOND_FRAGMENT_MIN_SECONDS),
            active_span // LAYERONE_SECOND_FRAGMENT_SPAN_DIVISOR,
        ),
    )
    second_start = max(active_start, second_position - second_size)
    reversed_fragment = effected[second_start:second_position][::-1]
    effected = _insert_audio_fragment(effected, second_position, reversed_fragment)

    active_start, active_end = _active_audio_bounds(effected)
    active_span = max(1, active_end - active_start)
    envelope = np.ones(effected.size, dtype=np.float32)
    for fraction, duration_ms, floor in LAYERONE_ENVELOPE_DIPS:
        center = active_start + int(active_span * fraction)
        dip_size = min(
            active_span,
            max(1, int(SAMPLE_RATE * duration_ms / 1000)),
        )
        dip_start = max(
            active_start,
            min(active_end - dip_size, center - dip_size // 2),
        )
        dip_end = dip_start + dip_size
        edge = min(
            int(SAMPLE_RATE * LAYERONE_ENVELOPE_EDGE_SECONDS), dip_size // 2
        )
        envelope[dip_start:dip_end] = floor
        if edge > 0:
            envelope[dip_start : dip_start + edge] = np.linspace(
                1.0, floor, edge, dtype=np.float32
            )
            envelope[dip_end - edge : dip_end] = np.linspace(
                floor, 1.0, edge, dtype=np.float32
            )
    effected *= envelope

    peak = float(np.max(np.abs(effected)))
    if peak > LAYERONE_PEAK_LIMIT:
        effected *= LAYERONE_PEAK_LIMIT / peak
    return effected.astype(np.float32, copy=False)


def _generate_chunks_worker(
    type_: str,
    slug: str,
    content_hash: str,
    document: SpeechDocument,
    plans: list[dict[str, Any]],
) -> None:
    status_key = _status_key(type_, slug, content_hash)
    offsets = Utf16OffsetMap(document.text)
    try:
        manifest = _initial_manifest(document, content_hash, plans)
        _atomic_json_write(_manifest_path(type_, slug, content_hash), manifest)
        _write_status(
            type_,
            slug,
            content_hash,
            {
                "status": "generating",
                "generated_chunks": 0,
                "total_chunks": len(plans),
                "playable": False,
            },
        )

        collected_chunks: list[np.ndarray] = []
        global_sample = 0
        previous_paragraph: int | None = None

        for plan in plans:
            chunk_parts: list[np.ndarray] = []
            chunk_start_sample = global_sample
            generated_statements: list[dict[str, Any]] = []

            for statement in plan["statements"]:
                paragraph_index = int(statement["paragraph"])
                if (
                    previous_paragraph is not None
                    and paragraph_index != previous_paragraph
                ):
                    gap_start_sample = global_sample
                    gap = np.zeros((PARAGRAPH_GAP_SAMPLES, 2), dtype=np.float32)
                    chunk_parts.append(gap)
                    global_sample += len(gap)
                    manifest["non_speech_intervals"].append(
                        {
                            "start_ms": round(
                                gap_start_sample * 1000 / SAMPLE_RATE, 3
                            ),
                            "end_ms": round(global_sample * 1000 / SAMPLE_RATE, 3),
                            "kind": "pause",
                        }
                    )

                statement_text = statement.get("speech_text") or document.text[
                    statement["start"] : statement["end"]
                ]
                if statement["kind"] == "layerone":
                    statement_audio = _center_stereo(
                        _apply_layerone_effect(_synthesize_statement(statement_text))
                    )
                elif statement.get("language") == "celestial" and not statement.get(
                    "understood", False
                ):
                    statement_audio = _celestial_bells(
                        statement.get("contour", "statement"),
                        _stable_seed(content_hash, statement["start"], statement["end"]),
                    )
                elif statement.get("language") == "abyssal":
                    speech = _synthesize_statement(statement_text)
                    statement_audio = _whisper_mix(
                        speech,
                        bool(statement.get("understood", False)),
                        _stable_seed(content_hash, statement["start"], statement["end"]),
                    )
                else:
                    statement_audio = _center_stereo(
                        _peak_normalize(
                            _synthesize_statement(statement_text),
                            SPEECH_NORMALIZATION_PEAK,
                        )
                    )

                start_sample = global_sample
                chunk_parts.append(statement_audio)
                global_sample += len(statement_audio)
                generated_statements.append(
                    {
                        "start": offsets.to_utf16(statement["start"]),
                        "end": offsets.to_utf16(statement["end"]),
                        "paragraph": paragraph_index,
                        "chunk": plan["index"],
                        "start_ms": round(start_sample * 1000 / SAMPLE_RATE, 3),
                        "end_ms": round(global_sample * 1000 / SAMPLE_RATE, 3),
                        **(
                            {
                                "language": statement["language"],
                                "understood": statement["understood"],
                            }
                            if statement.get("language")
                            else {}
                        ),
                    }
                )
                previous_paragraph = paragraph_index

            chunk_audio = (
                np.concatenate(chunk_parts)
                if chunk_parts
                else np.zeros(
                    (int(SAMPLE_RATE * EMPTY_AUDIO_SECONDS), 2), dtype=np.float32
                )
            )
            chunk_path = _chunk_path(type_, slug, content_hash, plan["index"])
            chunk_path.parent.mkdir(parents=True, exist_ok=True)
            sf.write(str(chunk_path), chunk_audio, SAMPLE_RATE)
            collected_chunks.append(chunk_audio)

            chunk_manifest = manifest["chunks"][plan["index"]]
            chunk_manifest.update(
                {
                    "generated": True,
                    "start_ms": round(chunk_start_sample * 1000 / SAMPLE_RATE, 3),
                    "end_ms": round(global_sample * 1000 / SAMPLE_RATE, 3),
                }
            )
            manifest["statements"].extend(generated_statements)
            manifest["duration_ms"] = round(global_sample * 1000 / SAMPLE_RATE, 3)
            _atomic_json_write(_manifest_path(type_, slug, content_hash), manifest)

            generated = plan["index"] + 1
            _write_status(
                type_,
                slug,
                content_hash,
                {
                    "status": "generating",
                    "generated_chunks": generated,
                    "total_chunks": len(plans),
                    "playable": generated >= MIN_PLAYABLE_CHUNKS,
                },
            )

        full_audio = (
            np.concatenate(collected_chunks)
            if collected_chunks
            else np.zeros(
                (int(SAMPLE_RATE * EMPTY_AUDIO_SECONDS), 2), dtype=np.float32
            )
        )
        cache = _cache_path(type_, slug, content_hash)
        _atomic_audio_write(cache, full_audio, SAMPLE_RATE, "WAV", "PCM_16")
        manifest = _read_json(_manifest_path(type_, slug, content_hash)) or manifest
        manifest = _finalize_manifest(type_, slug, content_hash, manifest)
        _write_status(
            type_,
            slug,
            content_hash,
            {
                "status": "ready",
                "generated_chunks": len(plans),
                "total_chunks": len(plans),
                "playable": True,
                "package_hash": manifest["package_hash"],
                "audio_source": "generated",
            },
        )
    except Exception:
        logger.exception("Generated narration failed")
        _reset_outputs(type_, slug, content_hash)
        _write_status(
            type_,
            slug,
            content_hash,
            {
                "status": "not_generated",
                "generated_chunks": 0,
                "total_chunks": 0,
                "playable": False,
                "error": "Speech synthesis failed",
            },
        )
    finally:
        _release_lock(type_, slug, content_hash)
        _evict_tts_cache()
        with state_lock:
            generation_status.pop(status_key, None)


@asynccontextmanager
async def lifespan(app: FastAPI):
    _cleanup_cache_versions()
    (_version_root() / "blog").mkdir(parents=True, exist_ok=True)
    (_version_root() / "lore").mkdir(parents=True, exist_ok=True)
    yield
    executor.shutdown(wait=False)


app = FastAPI(lifespan=lifespan)


@app.exception_handler(HTTPException)
async def no_store_http_error(_: Request, error: HTTPException) -> JSONResponse:
    headers = dict(error.headers or {})
    headers["Cache-Control"] = "no-store"
    return JSONResponse(
        {"detail": error.detail}, status_code=error.status_code, headers=headers
    )


@app.post("/generate")
async def generate(req: GenerateRequest):
    _validate_type_and_slug(req.type, req.slug)
    _validate_identity(req.content_hash, req.cache_version)
    _validate_document(req.document, req.content_hash)
    statements = _statement_ranges(req.document)
    plans = _chunk_plans(statements)
    if not plans:
        raise HTTPException(
            status_code=400, detail="No valid text chunks to synthesize"
        )

    package, narration_validation = _discover_narration_package(
        req.type, req.slug, req.document, req.content_hash, statements
    )
    current = _current_status(req.type, req.slug, req.content_hash)
    current_manifest = _read_json(_manifest_path(req.type, req.slug, req.content_hash)) or {}
    current_audio = _audio_path_from_manifest(
        req.type, req.slug, req.content_hash, current_manifest
    )
    cache_matches_source = (
        current["status"] == "ready"
        and current_audio.is_file()
        and (
            package is not None
            and current_manifest.get("source") == "prerecorded"
            and current_manifest.get("source_fingerprint") == package.source_fingerprint
            or package is None
            and current_manifest.get("source") == "generated"
        )
    )
    if cache_matches_source:
        response = dict(current)
        if narration_validation:
            response["narration_validation"] = narration_validation
        return JSONResponse(content=response, status_code=200)

    if not _acquire_lock(req.type, req.slug, req.content_hash):
        response = _current_status(req.type, req.slug, req.content_hash)
        if narration_validation:
            response["narration_validation"] = narration_validation
        return JSONResponse(content=response, status_code=409)

    _reset_outputs(req.type, req.slug, req.content_hash)
    if package is not None:
        _write_status(
            req.type,
            req.slug,
            req.content_hash,
            {
                "status": "generating",
                "generated_chunks": 0,
                "total_chunks": 1,
                "playable": False,
                "audio_source": "prerecorded",
            },
        )
        executor.submit(
            _assemble_prerecorded_worker,
            req.type,
            req.slug,
            req.content_hash,
            req.document,
            package,
        )
        return JSONResponse(
            content=_current_status(req.type, req.slug, req.content_hash),
            status_code=202,
        )

    manifest = _initial_manifest(req.document, req.content_hash, plans)
    _atomic_json_write(_manifest_path(req.type, req.slug, req.content_hash), manifest)
    _write_status(
        req.type,
        req.slug,
        req.content_hash,
        {
            "status": "generating",
            "generated_chunks": 0,
            "total_chunks": len(plans),
            "playable": False,
            **({"narration_validation": narration_validation} if narration_validation else {}),
        },
    )
    executor.submit(
        _generate_chunks_worker,
        req.type,
        req.slug,
        req.content_hash,
        req.document,
        plans,
    )
    response = _current_status(req.type, req.slug, req.content_hash)
    if narration_validation:
        response["narration_validation"] = narration_validation
    return JSONResponse(content=response, status_code=202)


@app.get("/status")
async def status(
    slug: str,
    type: str,
    content_hash: str | None = None,
    cache_version: str | None = None,
):
    _validate_type_and_slug(type, slug)
    _validate_identity(content_hash, cache_version)
    return JSONResponse(
        _current_status(type, slug, content_hash),
        headers={"Cache-Control": "no-store"},
    )


@app.get("/chunk/{type_}/{slug}/{index}")
async def chunk(
    type_: str,
    slug: str,
    index: int,
    content_hash: str | None = None,
    cache_version: str | None = None,
):
    _validate_type_and_slug(type_, slug)
    _validate_identity(content_hash, cache_version)
    if index < 0:
        raise HTTPException(status_code=400, detail="Chunk index must be >= 0")

    chunk_file = _chunk_path(type_, slug, content_hash, index)
    if chunk_file.exists():
        _touch_cache_entry(type_, slug, content_hash)
        return FileResponse(
            chunk_file,
            media_type="audio/wav",
            filename=f"{slug}-{content_hash[:12]}-{index:04d}.wav",
            content_disposition_type="inline",
            headers={"Cache-Control": "no-store"},
        )

    current = _current_status(type_, slug, content_hash)
    if current["status"] == "generating":
        raise HTTPException(status_code=425, detail="Chunk not ready yet")
    raise HTTPException(status_code=404, detail="Chunk not found")


def _validate_package_hash(package_hash: str | None) -> None:
    if not isinstance(package_hash, str) or not CONTENT_HASH_RE.fullmatch(package_hash):
        raise HTTPException(status_code=400, detail="Invalid or missing package hash")


def _load_finalized_package(
    type_: str, slug: str, content_hash: str, package_hash: str
) -> tuple[dict[str, Any], Path]:
    manifest = _read_json(_manifest_path(type_, slug, content_hash))
    if manifest is None:
        raise HTTPException(status_code=404, detail="Playback manifest not found")
    try:
        audio_path = _audio_path_from_manifest(type_, slug, content_hash, manifest)
    except ValueError as error:
        raise HTTPException(status_code=409, detail="Playback manifest has an invalid audio path") from error
    if not audio_path.is_file():
        raise HTTPException(status_code=404, detail="Audio not found")
    if manifest.get("cache_version") != CACHE_VERSION:
        raise HTTPException(status_code=409, detail="TTS cache version mismatch")
    if manifest.get("content_hash") != content_hash:
        raise HTTPException(status_code=409, detail="Speech document fingerprint mismatch")
    try:
        actual_audio_hash = _sha256_file(audio_path)
    except OSError as error:
        raise HTTPException(status_code=404, detail="Audio not found") from error
    if manifest.get("audio_sha256") != actual_audio_hash:
        raise HTTPException(status_code=409, detail="Finalized audio fingerprint mismatch")
    actual_package_hash = _calculate_package_hash(manifest)
    if manifest.get("package_hash") != actual_package_hash or package_hash != actual_package_hash:
        raise HTTPException(status_code=409, detail="Playback package fingerprint mismatch")
    return manifest, audio_path


@app.get("/audio/{type_}/{slug}")
async def audio(
    type_: str,
    slug: str,
    content_hash: str | None = None,
    cache_version: str | None = None,
    package_hash: str | None = None,
):
    _validate_type_and_slug(type_, slug)
    _validate_identity(content_hash, cache_version)
    _validate_package_hash(package_hash)
    manifest, cache = _load_finalized_package(type_, slug, content_hash, package_hash)
    _touch_cache_entry(type_, slug, content_hash)
    extension = "flac" if manifest.get("audio_file") == "audio.flac" else "wav"
    return RangeFileResponse(
        cache,
        media_type=manifest.get("audio_media_type", "audio/wav"),
        filename=f"{slug}-{package_hash[:12]}.{extension}",
        content_disposition_type="inline",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@app.get("/manifest/{type_}/{slug}")
async def playback_manifest(
    type_: str,
    slug: str,
    content_hash: str | None = None,
    cache_version: str | None = None,
    package_hash: str | None = None,
):
    _validate_type_and_slug(type_, slug)
    _validate_identity(content_hash, cache_version)
    _validate_package_hash(package_hash)
    manifest, _ = _load_finalized_package(type_, slug, content_hash, package_hash)
    _touch_cache_entry(type_, slug, content_hash)
    return JSONResponse(
        manifest,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )

