"""Validate every repository narration package against current speech content."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from config import BLOG_AUDIO_ROOT, LORE_AUDIO_ROOT
from narration import (
    NarrationValidationError,
    _Utf16OffsetMap,
    statement_ranges,
    validate_narration_package,
)


def _expected_statements(document: dict[str, Any]) -> list[dict[str, Any]]:
    offsets = _Utf16OffsetMap(document["text"])
    statements = statement_ranges(document)
    result: list[dict[str, Any]] = []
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
        result.append(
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
    return result


def _hash_text(value: str) -> str | None:
    if not value:
        return None
    import hashlib

    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def main() -> int:
    try:
        input_records = json.load(sys.stdin)
    except json.JSONDecodeError as error:
        print(f"Invalid document input: {error}", file=sys.stderr)
        return 2
    documents = {
        (record["type"], record["slug"]): record
        for record in input_records
        if isinstance(record, dict)
        and record.get("type") in {"blog", "lore"}
        and isinstance(record.get("slug"), str)
    }

    failures: list[str] = []
    checked = 0
    for type_, root in (("blog", BLOG_AUDIO_ROOT), ("lore", LORE_AUDIO_ROOT)):
        if not root.exists():
            continue
        if root.is_symlink() or not root.is_dir():
            failures.append(f"{root}: narration root must be a regular directory")
            continue
        for package_dir in sorted(root.iterdir()):
            if package_dir.name.startswith("."):
                continue
            if package_dir.is_symlink() or not package_dir.is_dir():
                failures.append(f"{package_dir}: narration package must be a regular directory")
                continue
            record = documents.get((type_, package_dir.name))
            if record is None:
                failures.append(f"{type_}/{package_dir.name}: no matching current post or test fixture")
                continue
            checked += 1
            try:
                package = validate_narration_package(
                    package_dir,
                    str(record["content_hash"]),
                    _expected_statements(record["document"]),
                )
                print(
                    f"VALID {type_}/{package_dir.name}: "
                    f"{len(package.segments)} lossless assets, "
                    f"{package.sample_rate} Hz, {package.channels} channels"
                )
            except (NarrationValidationError, OSError, ValueError, KeyError) as error:
                details = error.errors if isinstance(error, NarrationValidationError) else [str(error)]
                failures.extend(f"{type_}/{package_dir.name}: {detail}" for detail in details)

    print(f"Checked {checked} prerecorded narration package(s).")
    if failures:
        for failure in failures:
            print(f"ERROR {failure}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
