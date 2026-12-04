#!/usr/bin/env python3
"""
People matcher: which of a brand's listed people appear in some pictures, using OpenCV's own face models only
(YuNet to find faces, SFace to compare them). Reads local image files; downloads nothing.

  python3 match.py run --models-dir DIR [--job FILE | --job -] [--out FILE]
  python3 match.py verify-models --models-dir DIR
  python3 match.py selftest --models-dir DIR [--image FACE.jpg]

The job (JSON, a file or stdin):
  { "references": [{ "personId": "...", "images": ["/tmp/a.jpg"] }],
    "items": [{ "id": "...", "frames": [{ "path": "/tmp/f1.jpg", "t": 0.0 }] }],
    "options": { "match": 0.363, "maybe": 0.30, "minScore": 0.8, "minFacePx": 36 } }   (options optional)

The result (JSON, stdout or --out): thresholds and model files used, each reference's verdict (a reference photo must
show exactly one clear face; a person with no usable photo is reported and not matched), and per item the frames read,
faces seen, and per listed person the best similarity, the frame times matched and the "maybe" frame times.

Privacy: a face's features stay in memory for the frame being looked at and are never written. Only similarity to the
listed people leaves the process, and only for people at or above the "maybe" threshold.

Exit codes: 0 done (some frames or references may have failed, see the result), 2 bad job, 3 model files refused,
4 OpenCV missing or too old.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any, Dict, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import core  # noqa: E402  (after the path is set)

MANIFEST = os.path.join(HERE, "models.json")
# Pictures larger than this on their long side are made smaller before detection (footage frames arrive at about 1280).
MAX_SIDE = 1280


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def need_cv2():
    try:
        import cv2  # type: ignore
        import numpy  # type: ignore  # noqa: F401
    except ImportError:
        log("OpenCV is not installed. pip install -r scripts/people-match/requirements.txt (in a virtual environment).")
        sys.exit(4)
    if not hasattr(cv2, "FaceDetectorYN") or not hasattr(cv2, "FaceRecognizerSF"):
        log(f"OpenCV {cv2.__version__} has no FaceDetectorYN/FaceRecognizerSF; 4.8 or newer is needed.")
        sys.exit(4)
    return cv2


class Models:
    """The detector and recognizer, loaded only after their files pass the SHA-256 check."""

    def __init__(self, models_dir: str, opts: core.Options):
        cv2 = need_cv2()
        try:
            paths = core.verify_models(models_dir, core.load_manifest(MANIFEST))
        except core.ModelError as err:
            log(str(err))
            sys.exit(3)
        self.cv2 = cv2
        self.paths = paths
        # The detector keeps anything at or above the lower of the two score floors; each use filters further.
        floor = min(opts.min_score, opts.ref_min_score)
        self.detector = cv2.FaceDetectorYN.create(paths["detector"], "", (320, 320), floor, 0.3, 5000)
        self.recognizer = cv2.FaceRecognizerSF.create(paths["recognizer"], "")

    def read(self, path: str):
        img = self.cv2.imread(path, self.cv2.IMREAD_COLOR)
        if img is None:
            return None
        h, w = img.shape[:2]
        if max(h, w) > MAX_SIDE:
            scale = MAX_SIDE / float(max(h, w))
            img = self.cv2.resize(img, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=self.cv2.INTER_AREA)
        return img

    def faces(self, img, min_score: float, min_px: float) -> List[Any]:
        """Detections that pass the score and size floors: rows of [x, y, w, h, 10 landmark numbers, score]."""
        h, w = img.shape[:2]
        self.detector.setInputSize((w, h))
        _, found = self.detector.detect(img)
        if found is None:
            return []
        return [f for f in found if core.is_clear(float(f[14]), float(f[2]), float(f[3]), min_score, min_px)]

    def feature(self, img, face):
        """The face's SFace features, L2-normalised (so a dot product is the cosine similarity)."""
        import numpy as np  # type: ignore

        feat = self.recognizer.feature(self.recognizer.alignCrop(img, face)).flatten().astype("float32")
        norm = float(np.linalg.norm(feat))
        return feat / norm if norm > 0 else feat


def load_references(models: Models, job: core.Job) -> Tuple[Dict[str, List[Any]], List[Dict[str, Any]]]:
    """Each usable person's reference features, and a verdict per person (errors name the photo)."""
    opts = job.options
    usable: Dict[str, List[Any]] = {}
    verdicts: List[Dict[str, Any]] = []
    for ref in job.references:
        feats, errors = [], []
        for path in ref.images:
            img = models.read(path)
            if img is None:
                errors.append({"image": os.path.basename(path), "error": "could not read the picture"})
                continue
            faces = models.faces(img, opts.ref_min_score, opts.ref_min_face_px)
            problem = core.reference_error(len(faces))
            if problem:
                errors.append({"image": os.path.basename(path), "error": problem})
                continue
            feats.append(models.feature(img, faces[0]))
        if feats:
            usable[ref.person_id] = feats
        verdict: Dict[str, Any] = {"personId": ref.person_id, "imagesUsed": len(feats), "errors": errors}
        if not feats:
            verdict["error"] = "no usable reference photo: " + "; ".join(e["error"] for e in errors)
        verdicts.append(verdict)
    return usable, verdicts


def match_item(models: Models, item: core.Item, refs: Dict[str, List[Any]], opts: core.Options) -> Dict[str, Any]:
    import numpy as np  # type: ignore

    people = list(refs)
    # One matrix per person (references x features) so a face is compared with all of a person's photos at once.
    mats = {pid: np.stack(refs[pid]) for pid in people}
    result = core.ItemResult(item.id)
    for frame in item.frames:
        img = models.read(frame.path)
        if img is None:
            result.add_failure()
            continue
        faces = models.faces(img, opts.min_score, opts.min_face_px)
        scores = []
        for face in faces:
            feat = models.feature(img, face)
            scores.append({pid: float(np.max(mats[pid] @ feat)) for pid in people})
            del feat  # never kept beyond this face
        result.add_frame(frame.t, len(faces), core.assign_faces(scores, opts))
    return result.to_json()


def run(args: argparse.Namespace) -> int:
    try:
        raw = sys.stdin.read() if args.job in (None, "-") else open(args.job, "r", encoding="utf-8").read()
        job = core.parse_job(json.loads(raw))
    except (OSError, ValueError) as err:
        log(f"Bad job: {err}")
        return 2
    models = Models(args.models_dir, job.options)
    refs, verdicts = load_references(models, job)
    items = []
    for i, item in enumerate(job.items):
        if refs:
            items.append(match_item(models, item, refs, job.options))
        if (i + 1) % 25 == 0:
            log(f"{i + 1}/{len(job.items)} items")
    o = job.options
    out = {
        "version": 1,
        "models": {role: os.path.basename(p) for role, p in models.paths.items()},
        "thresholds": {"match": o.match, "maybe": o.maybe, "minScore": o.min_score, "minFacePx": o.min_face_px, "margin": o.margin},
        "references": verdicts,
        "items": items,
    }
    text = json.dumps(out, separators=(",", ":"))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
    else:
        sys.stdout.write(text + "\n")
    return 0


def verify(args: argparse.Namespace) -> int:
    try:
        paths = core.verify_models(args.models_dir, core.load_manifest(MANIFEST))
    except core.ModelError as err:
        log(str(err))
        return 3
    for role, p in paths.items():
        print(f"{role}: {os.path.basename(p)} ok")
    return 0


def selftest(args: argparse.Namespace) -> int:
    import unittest

    suite = unittest.defaultTestLoader.discover(HERE, pattern="test_core.py")
    if not unittest.TextTestRunner(stream=sys.stderr, verbosity=1).run(suite).wasSuccessful():
        return 1
    opts = core.Options()
    models = Models(args.models_dir, opts)
    import numpy as np  # type: ignore

    blank = np.full((480, 640, 3), 127, dtype=np.uint8)
    if models.faces(blank, opts.min_score, opts.min_face_px):
        log("FAIL: a face was found in a blank grey picture.")
        return 1
    log("ok: models load and a blank picture has no face")
    if not args.image:
        log("(pass --image with a photo of one face to also check detection and self-similarity)")
        return 0
    img = models.read(args.image)
    if img is None:
        log(f"FAIL: could not read {args.image}")
        return 1
    faces = models.faces(img, opts.ref_min_score, opts.ref_min_face_px)
    if len(faces) != 1:
        log(f"FAIL: expected one clear face in {args.image}, found {len(faces)}")
        return 1
    feat = models.feature(img, faces[0])
    flipped = models.cv2.flip(img, 1)
    ff = models.faces(flipped, opts.min_score, opts.min_face_px)
    self_sim = float(feat @ feat)
    flip_sim = float(models.feature(flipped, ff[0]) @ feat) if ff else None
    log(f"ok: one face; self-similarity {self_sim:.3f}; mirrored copy {flip_sim if flip_sim is None else round(flip_sim, 3)} (match at {opts.match})")
    if self_sim < 0.99 or (flip_sim is not None and flip_sim < opts.match):
        log("FAIL: the same face should match itself and its mirror image.")
        return 1
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Find a brand's listed people in pictures (OpenCV YuNet + SFace).")
    sub = parser.add_subparsers(dest="command", required=True)
    p_run = sub.add_parser("run", help="match a job")
    p_run.add_argument("--models-dir", required=True)
    p_run.add_argument("--job", help="job JSON file, or - for stdin (the default)")
    p_run.add_argument("--out", help="write the result here instead of stdout")
    p_run.set_defaults(fn=run)
    p_ver = sub.add_parser("verify-models", help="check the model files' SHA-256")
    p_ver.add_argument("--models-dir", required=True)
    p_ver.set_defaults(fn=verify)
    p_self = sub.add_parser("selftest", help="unit tests, model check, and an optional one-face photo check")
    p_self.add_argument("--models-dir", required=True)
    p_self.add_argument("--image")
    p_self.set_defaults(fn=selftest)
    args = parser.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
