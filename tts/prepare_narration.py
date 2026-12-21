"""Reconcile statement FLACs and write a current repository narration manifest."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any

import soundfile as sf

from config import BLOG_AUDIO_ROOT, LORE_AUDIO_ROOT
from narration import (
    MANIFEST_VERSION,
    OFFSET_UNIT,
    NarrationValidationError,
    _Utf16OffsetMap,
    reconcile_recordings,
    spoken_key,
    statement_ranges,
    validate_narration_package,
)


def _expected_statements(document: dict[str, Any]) -> list[dict[str, Any]]:
    offsets = _Utf16OffsetMap(document["text"])
    statements = statement_ranges(document)
    expected: list[dict[str, Any]] = []
    for index, statement in enumerate(statements):
        text = document["text"][statement["start"] : statement["end"]]
        before = (
            document["text"][statements[index - 1]["start"] : statements[index - 1]["end"]]
            if index > 0
            else ""
        )
        after = (
            document["text"][statements[index + 1]["start"] : statements[index + 1]["end"]]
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
                "context_before_hash": _hash_text(before),
                "context_after_hash": _hash_text(after),
            }
        )
    return expected


def _hash_text(value: str) -> str | None:
    if not value:
        return None
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _load_json(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"{path} must contain a JSON object")
    return value


def _asset_path(package_dir: Path, filename: Any) -> Path:
    if not isinstance(filename, str) or not (
        re.fullmatch(r"[0-9]{8}\.flac", filename)
        or re.fullmatch(r"interludes/[0-9]{8}\.flac", filename)
    ):
        raise ValueError(f"Invalid package audio filename: {filename!r}")
    path = package_dir / filename
    expected_parent = (
        package_dir / "interludes"
        if filename.startswith("interludes/")
        else package_dir
    )
    if (
        path.is_symlink()
        or expected_parent.is_symlink()
        or path.parent.resolve() != expected_parent.resolve()
        or not path.is_file()
    ):
        raise ValueError(f"Recording is missing or is not a regular file: {path}")
    return path


def _main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--document", type=Path, required=True, help="JSON exported by scripts/export-speech-document.ts")
    parser.add_argument("--recordings", type=Path, help="new FLAC files named by current statement order")
    parser.add_argument("--manifest-options", type=Path, help="JSON file with pause and interlude edits")
    parser.add_argument("--list-statements", action="store_true", help="print current recording order and text")
    parser.add_argument("--write", action="store_true", help="write the reconciled package; otherwise report a dry run")
    args = parser.parse_args()

    try:
        record = _load_json(args.document)
        type_ = str(record["type"])
        slug = str(record["slug"])
        content_hash = str(record["content_hash"])
        document = record["document"]
        if type_ not in {"blog", "lore"} or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug) or not isinstance(document, dict):
            raise ValueError("document export must include type, slug, content_hash, and document")
        if not re.fullmatch(r"[a-f0-9]{64}", content_hash):
            raise ValueError("content_hash must be a lowercase SHA-256 fingerprint")
        root = BLOG_AUDIO_ROOT if type_ == "blog" else LORE_AUDIO_ROOT
        package_dir = root / slug
        if package_dir.is_symlink():
            raise ValueError("narration package directory cannot be a symlink")
        if package_dir.exists() and not package_dir.is_dir():
            raise ValueError("narration package path must be a directory")
        expected = _expected_statements(document)
        if args.list_statements:
            for index, row in enumerate(expected, start=1):
                language = f" {row['language']}" if row.get("language") else ""
                print(f"{index:08d}.flac\t{row['kind']}{language}\t{row['text']}")
            return 0
        old_manifest_path = package_dir / "manifest.json"
        if old_manifest_path.is_symlink():
            raise ValueError("manifest.json cannot be a symlink")
        old_manifest = _load_json(old_manifest_path) if old_manifest_path.is_file() else {"statements": [], "interludes": []}
        matches, ambiguous, removed = reconcile_recordings(old_manifest, expected)
        recording_dir = args.recordings.resolve() if args.recordings else None
        options = _load_json(args.manifest_options) if args.manifest_options else {}
        statement_options = options.get("statements", {})
        if not isinstance(statement_options, dict):
            raise ValueError("manifest options 'statements' must be an object keyed by current statement order")
        for order_key, row in statement_options.items():
            if (
                not isinstance(order_key, str)
                or not order_key.isdecimal()
                or not 1 <= int(order_key) <= len(expected)
                or not isinstance(row, dict)
            ):
                raise ValueError("statement options must use current 1-based statement orders")

        statement_sources: dict[int, Path] = {}
        replacements: set[int] = set()
        missing: list[int] = []
        for statement_order, row in enumerate(expected, start=1):
            explicit = (
                recording_dir / f"{statement_order:08d}.flac"
                if recording_dir is not None
                else None
            )
            if explicit is not None and explicit.is_file():
                statement_sources[statement_order] = explicit
                replacements.add(statement_order)
            elif statement_order in matches:
                statement_sources[statement_order] = _asset_path(
                    package_dir, matches[statement_order].get("file")
                )
            else:
                missing.append(statement_order)

        if ambiguous:
            print(
                "Ambiguous repeated statements need a new recording named for current order: "
                + ", ".join(f"{value:08d}.flac" for value in ambiguous)
            )
        if missing:
            print("Missing recordings: " + ", ".join(f"{value:08d}.flac" for value in missing))
            print("No package was written. Add new recordings under --recordings and rerun.")
            return 1

        old_order_to_new = {
            int(old_row.get("statement_order", old_row.get("order", 0))): new_order
            for new_order, old_row in matches.items()
        }
        preserved_interludes: dict[int, list[tuple[dict[str, Any], Path]]] = {}
        if not options.get("drop_existing_interludes", False):
            for row in old_manifest.get("interludes", []):
                if not isinstance(row, dict):
                    continue
                new_after = old_order_to_new.get(row.get("after_statement"))
                if new_after is not None:
                    preserved_interludes.setdefault(new_after, []).append(
                        (row, _asset_path(package_dir, row.get("file")))
                    )

        authored_interludes = options.get("interludes", [])
        if not isinstance(authored_interludes, list):
            raise ValueError("manifest options 'interludes' must be an array")
        for interlude in authored_interludes:
            if not isinstance(interlude, dict):
                raise ValueError("each authored interlude must be an object")
            after_statement = interlude.get("after_statement")
            if not isinstance(after_statement, int) or isinstance(after_statement, bool) or not 1 <= after_statement <= len(expected):
                raise ValueError("authored interlude after_statement must identify a current statement")
            if interlude.get("kind") not in {"music", "ambience", "sound_effect"}:
                raise ValueError("authored interlude kind must be music, ambience, or sound_effect")
            source = Path(str(interlude.get("file", "")))
            if not source.is_absolute():
                source = args.manifest_options.resolve().parent / source
            if source.is_symlink() or not source.is_file():
                raise ValueError(f"authored interlude recording is missing or is not a regular file: {source}")
            entry = {
                "after_statement": after_statement,
                "kind": interlude["kind"],
                "transition_after_ms": interlude.get("transition_after_ms", 0),
            }
            if (
                not isinstance(entry["transition_after_ms"], int)
                or isinstance(entry["transition_after_ms"], bool)
                or not 0 <= entry["transition_after_ms"] <= 10_000
            ):
                raise ValueError("authored interlude transition_after_ms must be from 0 to 10000")
            preserved_interludes.setdefault(after_statement, []).append((entry, source))

        segments: list[tuple[str, int, dict[str, Any], Path]] = []
        for statement_order, expected_row in enumerate(expected, start=1):
            previous = matches.get(statement_order, {})
            authored = statement_options.get(str(statement_order), {})
            if not isinstance(authored, dict):
                raise ValueError(f"statement options for {statement_order} must be an object")
            statement_entry = {
                **expected_row,
                "statement_order": statement_order,
                "text_hash": hashlib.sha256(expected_row["text"].encode("utf-8")).hexdigest(),
                "spoken_hash": hashlib.sha256(
                    spoken_key(expected_row["text"]).encode("utf-8")
                ).hexdigest(),
                "pause_after_ms": authored.get("pause_after_ms", previous.get("pause_after_ms", 0)),
                "transition_after_ms": authored.get("transition_after_ms", previous.get("transition_after_ms", 0)),
            }
            pause_ms = statement_entry["pause_after_ms"]
            transition_ms = statement_entry["transition_after_ms"]
            if (
                not isinstance(pause_ms, int)
                or isinstance(pause_ms, bool)
                or not 0 <= pause_ms <= 120_000
                or not isinstance(transition_ms, int)
                or isinstance(transition_ms, bool)
                or not 0 <= transition_ms <= 10_000
                or pause_ms and transition_ms
            ):
                raise ValueError(f"statement {statement_order} has invalid pause or transition timing")
            segments.append(("statement", statement_order, statement_entry, statement_sources[statement_order]))
            for interlude, interlude_path in preserved_interludes.get(statement_order, []):
                segments.append(
                    (
                        "interlude",
                        statement_order,
                        {**interlude, "after_statement": statement_order},
                        interlude_path,
                    )
                )

        audio_infos = []
        for _, _, _, path in segments:
            info = sf.info(str(path))
            if info.format != "FLAC" or info.frames <= 0:
                raise ValueError(f"{path.name} must be a readable, non-empty FLAC recording")
            audio_infos.append(
                (int(info.samplerate), int(info.channels), str(info.subtype), int(info.frames))
            )
        if not audio_infos or any(info[:3] != audio_infos[0][:3] for info in audio_infos):
            raise ValueError("All statement recordings and interludes must share sample rate, bit depth, and channels")
        sample_rate, channels, subtype, _ = audio_infos[0]
        for index, (_, _, entry, _) in enumerate(segments):
            transition_ms = entry.get("transition_after_ms", 0)
            if (
                not isinstance(transition_ms, int)
                or isinstance(transition_ms, bool)
                or not 0 <= transition_ms <= 10_000
            ):
                raise ValueError(f"Audio segment {index + 1} has invalid transition timing")
            if transition_ms == 0:
                continue
            if index + 1 >= len(segments):
                raise ValueError("The final audio segment cannot have an outgoing transition")
            transition_samples = round(sample_rate * transition_ms / 1000)
            if transition_samples > min(audio_infos[index][3], audio_infos[index + 1][3]):
                raise ValueError(f"Transition after audio segment {index + 1} exceeds an adjacent recording")

        statements: list[dict[str, Any]] = []
        interludes: list[dict[str, Any]] = []
        staged: list[tuple[str, Path]] = []
        interlude_file_order = 0
        for order, (segment_kind, statement_order, entry, source_path) in enumerate(segments, start=1):
            if segment_kind == "statement":
                filename = f"{statement_order:08d}.flac"
            else:
                interlude_file_order += 1
                filename = f"interludes/{interlude_file_order:08d}.flac"
                entry = {**entry, "interlude_order": interlude_file_order}
            entry = {**entry, "order": order, "file": filename}
            staged.append((filename, source_path))
            if segment_kind == "statement":
                statements.append(entry)
            else:
                interludes.append(entry)

        manifest = {
            "version": MANIFEST_VERSION,
            "format": "FLAC",
            "offset_unit": OFFSET_UNIT,
            "document_hash": content_hash,
            "sample_rate": sample_rate,
            "channels": channels,
            "subtype": subtype,
            "statements": statements,
            "interludes": interludes,
        }
        reused_count = sum(1 for order in matches if order not in replacements)
        print(
            f"Reconciled {len(statements)} statements: {reused_count} reused, "
            f"{len(replacements)} replaced, {len(removed)} removed; "
            f"preserved {len(interludes)} interlude(s)."
        )
        if not args.write:
            print("Dry run only. Add --write to publish these files and manifest in the repository.")
            return 0

        package_dir.parent.mkdir(parents=True, exist_ok=True)
        stage = Path(tempfile.mkdtemp(prefix=f".{slug}.narration-", dir=package_dir.parent))
        backup = package_dir.with_name(f".{slug}.previous-narration-{uuid.uuid4().hex}")
        try:
            for filename, source_path in staged:
                destination = stage / filename
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source_path, destination)
            (stage / "manifest.json").write_text(
                json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            validate_narration_package(stage, content_hash, expected)
            if backup.exists():
                shutil.rmtree(backup)
            if package_dir.exists():
                package_dir.rename(backup)
            stage.rename(package_dir)
            if backup.exists():
                shutil.rmtree(backup)
        except Exception:
            if backup.exists():
                if package_dir.is_dir() and not package_dir.is_symlink():
                    shutil.rmtree(package_dir)
                elif package_dir.exists() or package_dir.is_symlink():
                    package_dir.unlink()
                backup.rename(package_dir)
            raise
        finally:
            if stage.exists():
                shutil.rmtree(stage)

        print(f"Wrote and validated {type_}/audio/{slug}.")
        return 0
    except (
        NarrationValidationError,
        OSError,
        RuntimeError,
        ValueError,
        KeyError,
        json.JSONDecodeError,
    ) as error:
        details = error.errors if isinstance(error, NarrationValidationError) else [str(error)]
        for detail in details:
            print(f"ERROR {detail}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(_main())
