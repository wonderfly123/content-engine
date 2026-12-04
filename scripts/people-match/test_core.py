"""Tests for core.py. Standard library only: python3 -m unittest discover -s scripts/people-match -p 'test_core.py'"""
import hashlib
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import core  # noqa: E402

PERSON_A = "11111111-1111-4111-8111-111111111111"
PERSON_B = "22222222-2222-4222-8222-222222222222"


def job(**over):
    base = {"references": [{"personId": PERSON_A, "images": ["/tmp/a.jpg"]}], "items": [{"id": "x", "frames": [{"path": "/tmp/f.jpg", "t": 1.5}]}]}
    base.update(over)
    return base


class ParseJob(unittest.TestCase):
    def test_reads_a_job_and_defaults(self):
        j = core.parse_job(job())
        self.assertEqual(j.references[0].person_id, PERSON_A)
        self.assertEqual(j.items[0].frames[0].t, 1.5)
        self.assertEqual(j.options.match, core.COSINE_MATCH)

    def test_refuses_bad_shapes(self):
        bad = [
            [],
            job(references=[]),
            job(references=[{"personId": PERSON_A, "images": []}]),
            job(references=[{"personId": PERSON_A, "images": ["a"]}, {"personId": PERSON_A, "images": ["b"]}]),
            job(items=[{"id": "x", "frames": [{"path": "/f", "t": -1}]}]),
            job(items=[{"id": "x", "frames": [{"path": "/f", "t": float("nan")}]}]),
            job(items=[{"id": "x", "frames": []}, {"id": "x", "frames": []}]),
            job(items=[{"id": "x", "frames": [{"path": "a\x00b", "t": 0}]}]),
            job(options={"match": 0.3, "maybe": 0.4}),
            job(options={"match": True}),
        ]
        for b in bad:
            with self.assertRaises(core.JobError, msg=json.dumps(b, default=str)):
                core.parse_job(b)

    def test_takes_thresholds(self):
        j = core.parse_job(job(options={"match": 0.4, "maybe": 0.33, "minFacePx": 48}))
        self.assertEqual((j.options.match, j.options.maybe, j.options.min_face_px), (0.4, 0.33, 48))


class Models(unittest.TestCase):
    def manifest(self, digest):
        spec = lambda f: {"file": f, "sha256": digest, "url": "https://example.test/" + f}  # noqa: E731
        return {"detector": spec("det.onnx"), "recognizer": spec("rec.onnx")}

    def test_verifies_hashes_and_refuses_a_changed_file(self):
        with tempfile.TemporaryDirectory() as d:
            for name in ("det.onnx", "rec.onnx"):
                with open(os.path.join(d, name), "wb") as f:
                    f.write(b"model")
            good = hashlib.sha256(b"model").hexdigest()
            self.assertEqual(set(core.verify_models(d, self.manifest(good))), {"detector", "recognizer"})
            with self.assertRaises(core.ModelError):
                core.verify_models(d, self.manifest("0" * 64))
            with self.assertRaises(core.ModelError):
                core.verify_models(d, self.manifest(None))
            os.remove(os.path.join(d, "rec.onnx"))
            with self.assertRaises(core.ModelError):
                core.verify_models(d, self.manifest(good))

    def test_refuses_a_file_name_with_a_folder(self):
        m = self.manifest("a" * 64)
        m["detector"]["file"] = "../det.onnx"
        with self.assertRaises(core.ModelError):
            core.verify_models("/tmp", m)

    def test_the_shipped_manifest_names_both_models(self):
        here = os.path.dirname(os.path.abspath(__file__))
        models = core.load_manifest(os.path.join(here, "models.json"))
        for role in ("detector", "recognizer"):
            self.assertEqual(len(models[role]["sha256"]), 64)
            self.assertTrue(models[role]["file"].endswith(".onnx"))


class Faces(unittest.TestCase):
    def test_clear_faces_only(self):
        self.assertTrue(core.is_clear(0.95, 80, 90, 0.8, 36))
        self.assertFalse(core.is_clear(0.7, 80, 90, 0.8, 36))
        self.assertFalse(core.is_clear(0.95, 20, 90, 0.8, 36))

    def test_reference_needs_exactly_one_face(self):
        self.assertIsNone(core.reference_error(1))
        self.assertIn("no clear face", core.reference_error(0))
        self.assertIn("2 clear faces", core.reference_error(2))


class Assign(unittest.TestCase):
    opts = core.Options()

    def test_match_maybe_and_nobody(self):
        out = core.assign_faces([{PERSON_A: 0.5, PERSON_B: 0.1}, {PERSON_A: 0.05, PERSON_B: 0.32}, {PERSON_A: 0.1, PERSON_B: 0.2}], self.opts)
        self.assertEqual(out[PERSON_A]["level"], "match")
        self.assertEqual(out[PERSON_B]["level"], "maybe")
        self.assertEqual(len(out), 2)

    def test_a_face_is_one_person_and_a_lookalike_tie_is_only_maybe(self):
        out = core.assign_faces([{PERSON_A: 0.45, PERSON_B: 0.44}], self.opts)
        self.assertEqual(list(out), [PERSON_A])
        self.assertEqual(out[PERSON_A]["level"], "maybe")

    def test_a_person_keeps_their_best_face(self):
        out = core.assign_faces([{PERSON_A: 0.31}, {PERSON_A: 0.6}], self.opts)
        self.assertEqual(out[PERSON_A], {"s": 0.6, "level": "match"})


class Result(unittest.TestCase):
    def test_adds_frames_and_never_holds_features(self):
        r = core.ItemResult("asset-1")
        r.add_frame(2.0, 2, {PERSON_A: {"s": 0.5, "level": "match"}})
        r.add_frame(0.0, 1, {PERSON_A: {"s": 0.31, "level": "maybe"}})
        r.add_frame(1.0, 0, {})
        r.add_failure()
        j = r.to_json()
        self.assertEqual((j["framesRead"], j["framesFailed"], j["facesSeen"], j["framesWithFaces"]), (3, 1, 3, 2))
        p = j["people"][0]
        self.assertEqual((p["personId"], p["best"], p["matched"]), (PERSON_A, 0.5, True))
        self.assertEqual(p["frames"], [{"t": 2.0, "s": 0.5}])
        self.assertEqual(p["maybeFrames"], [{"t": 0.0, "s": 0.31}])
        self.assertEqual(set(p), {"personId", "best", "matched", "frames", "maybeFrames"})


if __name__ == "__main__":
    unittest.main()
