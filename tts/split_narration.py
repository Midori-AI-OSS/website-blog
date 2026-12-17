"""Split a continuous, lossless FLAC recording at reviewed sample boundaries."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

import soundfile as sf

from narration import statement_ranges


def split_source_audio(source_path: Path, sample_boundaries: list[int], output_dir: Path) -> list[Path]:
    """Write one bit-depth-preserving FLAC file for every adjacent boundary pair."""
    temporary_root = os.path.realpath(tempfile.gettempdir())
    temporary_prefix = os.path.join(temporary_root, "")
    output_path = os.path.realpath(os.fspath(output_dir))
    if output_path == temporary_root or not output_path.startswith(temporary_prefix):
        raise ValueError("split output must be a child of the system temporary directory")
    output_dir = Path(output_path)

    info = sf.info(str(source_path))
    if info.format != "FLAC" or info.subtype not in {"PCM_16", "PCM_24", "PCM_32"}:
        raise ValueError("source recording must be a PCM FLAC file")
    if info.frames <= 0 or info.samplerate <= 0 or info.channels <= 0:
        raise ValueError("source recording has invalid audio dimensions")
    if (
        len(sample_boundaries) < 2
        or any(not isinstance(value, int) or isinstance(value, bool) for value in sample_boundaries)
        or sample_boundaries[0] != 0
        or sample_boundaries[-1] != info.frames
        or any(right <= left for left, right in zip(sample_boundaries, sample_boundaries[1:]))
    ):
        raise ValueError("sample boundaries must cover the complete recording with increasing integer positions")
    if output_dir.exists():
        raise FileExistsError(f"output directory already exists: {output_dir}")

    output_dir.parent.mkdir(parents=True, exist_ok=True)
    temporary_parent = Path(
        tempfile.mkdtemp(prefix=f".{output_dir.name}.split-", dir=output_dir.parent)
    )
    staged_files: list[Path] = []
    try:
        with sf.SoundFile(str(source_path), mode="r") as source:
            for order, (start, end) in enumerate(
                zip(sample_boundaries[:-1], sample_boundaries[1:], strict=True), start=1
            ):
                filename = f"{order:08d}.flac"
                staged_path = temporary_parent / filename
                source.seek(start)
                remaining = end - start
                with sf.SoundFile(
                    str(staged_path),
                    mode="w",
                    samplerate=info.samplerate,
                    channels=info.channels,
                    format="FLAC",
                    subtype=info.subtype,
                ) as target:
                    while remaining:
                        block = source.read(
                            min(262_144, remaining), dtype="int32", always_2d=True
                        )
                        if block.shape[0] == 0:
                            raise ValueError("source recording ended before an alignment boundary")
                        target.write(block)
                        remaining -= int(block.shape[0])
                output_info = sf.info(str(staged_path))
                if (
                    output_info.frames != end - start
                    or output_info.format != "FLAC"
                    or output_info.samplerate != info.samplerate
                    or output_info.channels != info.channels
                    or output_info.subtype != info.subtype
                ):
                    raise ValueError(f"split file did not preserve source audio format: {filename}")
                staged_files.append(staged_path)
        temporary_parent.rename(output_dir)
        return [output_dir / path.name for path in staged_files]
    except Exception:
        if temporary_parent.exists():
            shutil.rmtree(temporary_parent)
        raise


def _read_object(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"{path} must contain a JSON object")
    return value


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--document", type=Path, required=True, help="canonical speech-document export")
    parser.add_argument("--source", type=Path, required=True, help="continuous PCM FLAC recording")
    parser.add_argument("--alignment", type=Path, required=True, help="reviewed sample-boundary JSON")
    parser.add_argument(
        "--output",
        type=Path,
        required=True,
        help="new directory under the system temporary directory for numbered statement FLACs",
    )
    args = parser.parse_args()

    try:
        record = _read_object(args.document)
        alignment = _read_object(args.alignment)
        document = record.get("document")
        if not isinstance(document, dict):
            raise ValueError("speech-document export is missing its document object")
        if alignment.get("content_hash") != record.get("content_hash"):
            raise ValueError("alignment content_hash does not match the exported speech document")
        source_hash = _sha256_file(args.source)
        if alignment.get("source_sha256") != source_hash:
            raise ValueError("alignment source_sha256 does not match the continuous recording")
        source_info = sf.info(str(args.source))
        if alignment.get("sample_rate") != source_info.samplerate:
            raise ValueError("alignment sample_rate does not match the continuous recording")
        expected_count = len(statement_ranges(document))
        boundaries = alignment.get("sample_boundaries")
        if not isinstance(boundaries, list) or len(boundaries) != expected_count + 1:
            raise ValueError(
                f"alignment must provide {expected_count + 1} sample boundaries for {expected_count} statements"
            )
        paths = split_source_audio(args.source, boundaries, args.output)
        print(f"Wrote {len(paths)} lossless statement FLAC files to {args.output}.")
        return 0
    except (OSError, RuntimeError, ValueError, KeyError, json.JSONDecodeError) as error:
        print(f"ERROR {error}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
