import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

import server
from config import CACHE_VERSION, SAMPLE_RATE
from narration import build_source_manifest
from narration import NarrationValidationError, validate_narration_package
from split_narration import split_source_audio


def make_document() -> server.SpeechDocument:
    text = "First. Second."
    return server.SpeechDocument(
        text=text,
        offset_unit=server.OFFSET_UNIT,
        paragraphs=[server.SpeechParagraph(start=0, end=len(text), kind="prose")],
        language_spans=[],
    )


def write_fixture_package(
    package_dir: Path,
    document: server.SpeechDocument,
    content_hash: str,
    *,
    include_interlude: bool = True,
    omit_second_statement: bool = False,
    audio_variant: float = 0.2,
) -> None:
    package_dir.mkdir(parents=True, exist_ok=True)
    statements = server._statement_ranges(document)
    expected = server._expected_narration_statements(document, statements)
    first_path = package_dir / "00000001.flac"
    second_path = package_dir / "00000002.flac"
    sf.write(
        str(first_path),
        np.full((SAMPLE_RATE // 10, 2), audio_variant, dtype=np.float32),
        SAMPLE_RATE,
        format="FLAC",
        subtype="PCM_16",
    )
    sf.write(
        str(second_path),
        np.full((SAMPLE_RATE // 5, 2), -audio_variant, dtype=np.float32),
        SAMPLE_RATE,
        format="FLAC",
        subtype="PCM_16",
    )
    if include_interlude:
        interludes_dir = package_dir / "interludes"
        interludes_dir.mkdir()
        sf.write(
            str(interludes_dir / "00000001.flac"),
            np.full((SAMPLE_RATE // 5, 2), audio_variant / 2, dtype=np.float32),
            SAMPLE_RATE,
            format="FLAC",
            subtype="PCM_16",
        )

    manifest = build_source_manifest(
        content_hash,
        expected,
        [first_path, second_path],
        SAMPLE_RATE,
        2,
        "PCM_16",
    )
    if include_interlude:
        manifest["statements"][1]["order"] = 3
        manifest["statements"][0]["pause_after_ms"] = 250
        manifest["interludes"] = [
            {
                "order": 2,
                "interlude_order": 1,
                "after_statement": 1,
                "kind": "ambience",
                "file": "interludes/00000001.flac",
                "transition_after_ms": 50,
            }
        ]
    (package_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    if omit_second_statement:
        second_path.unlink()


class PrerecordedNarrationTest(unittest.TestCase):
    def test_intermediate_audio_file_is_not_advertised_as_ready(self):
        content_hash = "a" * 64

        with tempfile.TemporaryDirectory() as temporary:
            with patch.object(server, "TTS_DIR", Path(temporary)):
                cache_root = server._cache_root("blog", "assembly-race", content_hash)
                cache_root.mkdir(parents=True)
                (cache_root / "manifest.json").write_text(
                    json.dumps(
                        {
                            "content_hash": content_hash,
                            "audio_file": "audio.flac",
                            "source": "prerecorded",
                        }
                    ),
                    encoding="utf-8",
                )
                (cache_root / "audio.flac").write_bytes(b"partially finalized")
                server._acquire_lock("blog", "assembly-race", content_hash)
                server._write_status(
                    "blog",
                    "assembly-race",
                    content_hash,
                    {
                        "status": "generating",
                        "generated_chunks": 0,
                        "total_chunks": 1,
                        "playable": False,
                    },
                )

                status = server._current_status("blog", "assembly-race", content_hash)

                self.assertEqual(status["status"], "generating")
                server._release_lock("blog", "assembly-race", content_hash)

    def test_continuous_flac_split_preserves_every_sample_and_source_format(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_path = root / "continuous.flac"
            output_dir = root / "statement-recordings"
            source_audio = np.linspace(-0.5, 0.5, 20_000, dtype=np.float32).reshape(10_000, 2)
            sf.write(
                str(source_path),
                source_audio,
                SAMPLE_RATE,
                format="FLAC",
                subtype="PCM_24",
            )
            expected, _ = sf.read(str(source_path), dtype="int32", always_2d=True)

            paths = split_source_audio(source_path, [0, 4_000, 10_000], output_dir)
            parts = [sf.read(str(path), dtype="int32", always_2d=True)[0] for path in paths]
            actual = np.concatenate(parts)

            self.assertEqual([path.name for path in paths], ["00000001.flac", "00000002.flac"])
            self.assertTrue(np.array_equal(actual, expected))
            self.assertTrue(
                all(sf.info(str(path)).subtype == "PCM_24" for path in paths)
            )

    def test_continuous_flac_split_rejects_output_outside_system_temporary_directory(self):
        outside_temporary_directory = Path(tempfile.gettempdir()).parent / "split-output"

        with self.assertRaisesRegex(ValueError, "system temporary directory"):
            split_source_audio(
                Path("unused-source.flac"),
                [],
                outside_temporary_directory,
            )

    def test_worker_failures_return_safe_status_errors(self):
        document = make_document()
        content_hash = server._calculate_document_hash(document)
        client = TestClient(server.app)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package_dir = root / "blog-audio" / "assembly-failure"
            write_fixture_package(
                package_dir,
                document,
                content_hash,
                include_interlude=False,
            )

            with (
                patch.object(server, "BLOG_AUDIO_ROOT", root / "blog-audio"),
                patch.object(server, "TTS_DIR", root / "tts-cache"),
            ):
                package, errors = server._discover_narration_package(
                    "blog",
                    "assembly-failure",
                    document,
                    content_hash,
                    server._statement_ranges(document),
                )
                self.assertIsNotNone(package)
                self.assertIsNone(errors)

                with patch.object(
                    server.sf,
                    "read",
                    side_effect=RuntimeError("private assembly detail"),
                ):
                    server._assemble_prerecorded_worker(
                        "blog", "assembly-failure", content_hash, document, package
                    )

                assembly_response = client.get(
                    "/status",
                    params={
                        "type": "blog",
                        "slug": "assembly-failure",
                        "content_hash": content_hash,
                        "cache_version": CACHE_VERSION,
                    },
                )

                with patch.object(
                    server,
                    "_synthesize_statement",
                    side_effect=RuntimeError("private synthesis detail"),
                ):
                    server._generate_chunks_worker(
                        "blog",
                        "synthesis-failure",
                        content_hash,
                        document,
                        server._chunk_plans(server._statement_ranges(document)),
                    )

                synthesis_response = client.get(
                    "/status",
                    params={
                        "type": "blog",
                        "slug": "synthesis-failure",
                        "content_hash": content_hash,
                        "cache_version": CACHE_VERSION,
                    },
                )
                server._write_status(
                    "blog",
                    "legacy-failure",
                    content_hash,
                    {
                        "status": "not_generated",
                        "error": "private legacy exception detail",
                    },
                )
                legacy_response = client.get(
                    "/status",
                    params={
                        "type": "blog",
                        "slug": "legacy-failure",
                        "content_hash": content_hash,
                        "cache_version": CACHE_VERSION,
                    },
                )

        self.assertEqual(assembly_response.status_code, 200)
        self.assertEqual(
            assembly_response.json()["error"], "Prerecorded narration assembly failed"
        )
        self.assertNotIn("private assembly detail", assembly_response.text)
        self.assertEqual(synthesis_response.status_code, 200)
        self.assertEqual(synthesis_response.json()["error"], "Speech synthesis failed")
        self.assertNotIn("private synthesis detail", synthesis_response.text)
        self.assertEqual(legacy_response.status_code, 200)
        self.assertEqual(legacy_response.json()["error"], "Narration generation failed")
        self.assertNotIn("private legacy exception detail", legacy_response.text)

    def test_valid_lossless_package_assembles_with_pause_interlude_and_seek_timings(self):
        document = make_document()
        content_hash = server._calculate_document_hash(document)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            packages = root / "blog-audio"
            package_dir = packages / "prerecorded-seek"
            write_fixture_package(package_dir, document, content_hash)

            with (
                patch.object(server, "BLOG_AUDIO_ROOT", packages),
                patch.object(server, "TTS_DIR", root / "tts-cache"),
                patch.object(server, "_synthesize_statement", side_effect=AssertionError("must not synthesize")),
            ):
                statements = server._statement_ranges(document)
                package, errors = server._discover_narration_package(
                    "blog", "prerecorded-seek", document, content_hash, statements
                )
                self.assertIsNotNone(package)
                self.assertIsNone(errors)
                server._assemble_prerecorded_worker(
                    "blog", "prerecorded-seek", content_hash, document, package
                )

                client = TestClient(server.app)
                response_manifest = client.get(
                    "/manifest/blog/prerecorded-seek",
                    params={
                        "content_hash": content_hash,
                        "cache_version": CACHE_VERSION,
                        "package_hash": server._read_json(
                            server._manifest_path("blog", "prerecorded-seek", content_hash)
                        )["package_hash"],
                    },
                )
                manifest = response_manifest.json()
                response_audio = client.get(
                    "/audio/blog/prerecorded-seek",
                    params={
                        "content_hash": content_hash,
                        "cache_version": CACHE_VERSION,
                        "package_hash": manifest["package_hash"],
                    },
                    headers={"Range": "bytes=0-31"},
                )
                stale_hash = client.get(
                    "/audio/blog/prerecorded-seek",
                    params={
                        "content_hash": content_hash,
                        "cache_version": CACHE_VERSION,
                        "package_hash": "0" * 64,
                    },
                )
                missing_hash = client.get(
                    "/audio/blog/prerecorded-seek",
                    params={
                        "content_hash": content_hash,
                        "cache_version": CACHE_VERSION,
                    },
                )

        self.assertEqual(response_manifest.status_code, 200)
        self.assertEqual(
            response_manifest.headers["cache-control"],
            "public, max-age=31536000, immutable",
        )
        self.assertEqual(manifest["source"], "prerecorded")
        self.assertEqual(manifest["audio_media_type"], "audio/flac")
        self.assertEqual(manifest["duration_ms"], 700)
        self.assertEqual(
            [(row["start_ms"], row["end_ms"]) for row in manifest["statements"]],
            [(0, 100), (500, 700)],
        )
        self.assertEqual(
            manifest["non_speech_intervals"],
            [
                {"start_ms": 100, "end_ms": 350, "kind": "pause"},
                {"start_ms": 350, "end_ms": 500, "kind": "ambience"},
            ],
        )
        self.assertEqual(response_audio.status_code, 206)
        self.assertEqual(response_audio.headers["content-type"], "audio/flac")
        self.assertEqual(response_audio.headers["content-length"], "32")
        self.assertEqual(response_audio.headers["content-range"].split("/")[0], "bytes 0-31")
        self.assertEqual(
            response_audio.headers["cache-control"],
            "public, max-age=31536000, immutable",
        )
        self.assertEqual(stale_hash.status_code, 409)
        self.assertEqual(stale_hash.headers["cache-control"], "no-store")
        self.assertEqual(missing_hash.status_code, 400)
        self.assertEqual(missing_hash.headers["cache-control"], "no-store")

    def test_incomplete_package_is_rejected_and_generate_selects_tts_fallback(self):
        document = make_document()
        content_hash = server._calculate_document_hash(document)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            packages = root / "blog-audio"
            package_dir = packages / "incomplete-recording"
            write_fixture_package(
                package_dir,
                document,
                content_hash,
                include_interlude=False,
                omit_second_statement=True,
            )
            client = TestClient(server.app)
            with (
                patch.object(server, "BLOG_AUDIO_ROOT", packages),
                patch.object(server, "TTS_DIR", root / "tts-cache"),
                patch.object(server.executor, "submit") as submit,
            ):
                response = client.post(
                    "/generate",
                    json={
                        "type": "blog",
                        "slug": "incomplete-recording",
                        "content_hash": content_hash,
                        "cache_version": CACHE_VERSION,
                        "document": document.model_dump(),
                    },
                )

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.json()["narration_validation"]["valid"], False)
        self.assertTrue(response.json()["narration_validation"]["errors"])
        self.assertIs(submit.call_args.args[0], server._generate_chunks_worker)

    def test_content_fingerprint_changes_when_prerecorded_audio_bytes_change(self):
        document = make_document()
        content_hash = server._calculate_document_hash(document)
        statements = server._statement_ranges(document)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            audio_root = root / "blog-audio"
            package_dir = audio_root / "fingerprint-post"
            with (
                patch.object(server, "BLOG_AUDIO_ROOT", audio_root),
                patch.object(server, "TTS_DIR", root / "tts-cache"),
                patch.object(server, "_synthesize_statement", side_effect=AssertionError("must not synthesize")),
            ):
                write_fixture_package(
                    package_dir,
                    document,
                    content_hash,
                    include_interlude=False,
                    audio_variant=0.1,
                )
                first, errors = server._discover_narration_package(
                    "blog", "fingerprint-post", document, content_hash, statements
                )
                server._assemble_prerecorded_worker(
                    "blog", "fingerprint-post", content_hash, document, first
                )
                first_manifest = server._read_json(
                    server._manifest_path("blog", "fingerprint-post", content_hash)
                )
                write_fixture_package(
                    package_dir,
                    document,
                    content_hash,
                    include_interlude=False,
                    audio_variant=0.4,
                )
                second, second_errors = server._discover_narration_package(
                    "blog", "fingerprint-post", document, content_hash, statements
                )
                server._assemble_prerecorded_worker(
                    "blog", "fingerprint-post", content_hash, document, second
                )
                second_manifest = server._read_json(
                    server._manifest_path("blog", "fingerprint-post", content_hash)
                )

        self.assertIsNone(errors)
        self.assertIsNone(second_errors)
        self.assertNotEqual(first.source_fingerprint, second.source_fingerprint)
        self.assertNotEqual(first_manifest["package_hash"], second_manifest["package_hash"])

    def test_manifest_rejects_crossfades_longer_than_adjacent_recordings(self):
        document = make_document()
        content_hash = server._calculate_document_hash(document)

        with tempfile.TemporaryDirectory() as temporary:
            package_dir = Path(temporary) / "package"
            write_fixture_package(package_dir, document, content_hash)
            manifest_path = package_dir / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["interludes"][0]["transition_after_ms"] = 300
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            with self.assertRaises(NarrationValidationError) as invalid:
                validate_narration_package(
                    package_dir,
                    content_hash,
                    server._expected_narration_statements(
                        document, server._statement_ranges(document)
                    ),
                )

        self.assertTrue(
            any("exceeds an adjacent recording" in error for error in invalid.exception.errors)
        )


if __name__ == "__main__":
    unittest.main()
