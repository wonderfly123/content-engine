"""
The people matcher's rules, apart from the face models: checking the job and the model files, which detections count,
whether a reference photo is usable, which listed person a face is, and what one item's result says.

Standard library only (no OpenCV, no numpy), so test_core.py runs on any Python 3.9+ with nothing installed.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence

# OpenCV's documented SFace thresholds: two faces are the same person when cosine similarity >= 0.363 (or L2 distance
# <= 1.128). From the FaceRecognizerSF tutorial (doc/tutorials/dnn/dnn_face) and opencv_zoo's sface.py.
COSINE_MATCH = 0.363
# Below the match threshold but close: reported separately as "maybe" for a person to confirm. Our choice, not OpenCV's.
COSINE_MAYBE = 0.30
# A face in footage counts only when the detector is this sure and its box is at least this many pixels on its short side.
MIN_SCORE = 0.8
MIN_FACE_PX = 36
# A reference photo needs one face that is clearer than that.
REF_MIN_SCORE = 0.9
REF_MIN_FACE_PX = 64
# When one face is about as close to two listed people (within this much), it is only a "maybe" for the closer one.
AMBIGUOUS_MARGIN = 0.03

MAX_PEOPLE = 100
MAX_IMAGES_PER_PERSON = 10
MAX_ITEMS = 5000
MAX_FRAMES_PER_ITEM = 2000
MAX_ID_LENGTH = 200


class JobError(ValueError):
    """The job is not valid; nothing was matched."""


class ModelError(RuntimeError):
    """A model file is missing or is not the file models.json names."""


@dataclass
class Options:
    match: float = COSINE_MATCH
    maybe: float = COSINE_MAYBE
    min_score: float = MIN_SCORE
    min_face_px: int = MIN_FACE_PX
    ref_min_score: float = REF_MIN_SCORE
    ref_min_face_px: int = REF_MIN_FACE_PX
    margin: float = AMBIGUOUS_MARGIN


@dataclass
class Frame:
    path: str
    t: float


@dataclass
class Item:
    id: str
    frames: List[Frame]


@dataclass
class Reference:
    person_id: str
    images: List[str]


@dataclass
class Job:
    references: List[Reference]
    items: List[Item]
    options: Options = field(default_factory=Options)


def _text(value: Any, what: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_ID_LENGTH:
        raise JobError(f"{what} must be a non-empty string of at most {MAX_ID_LENGTH} characters.")
    return value


def _path(value: Any, what: str) -> str:
    if not isinstance(value, str) or not value or "\x00" in value or len(value) > 4096:
        raise JobError(f"{what} must be a file path.")
    return value


def _number(value: Any, what: str, lo: float, hi: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not lo <= value <= hi:
        raise JobError(f"{what} must be a number from {lo} to {hi}.")
    return float(value)


def parse_job(obj: Any) -> Job:
    """Checks a job read from JSON: { references: [{personId, images}], items: [{id, frames: [{path, t}]}], options? }."""
    if not isinstance(obj, dict):
        raise JobError("The job must be a JSON object.")
    refs_in = obj.get("references")
    items_in = obj.get("items")
    if not isinstance(refs_in, list) or not 1 <= len(refs_in) <= MAX_PEOPLE:
        raise JobError(f"references must list 1 to {MAX_PEOPLE} people.")
    if not isinstance(items_in, list) or len(items_in) > MAX_ITEMS:
        raise JobError(f"items must be a list of at most {MAX_ITEMS}.")
    refs: List[Reference] = []
    seen_people = set()
    for i, r in enumerate(refs_in):
        if not isinstance(r, dict):
            raise JobError(f"references[{i}] must be an object.")
        pid = _text(r.get("personId"), f"references[{i}].personId")
        if pid in seen_people:
            raise JobError(f"references lists {pid} twice.")
        seen_people.add(pid)
        images = r.get("images")
        if not isinstance(images, list) or not 1 <= len(images) <= MAX_IMAGES_PER_PERSON:
            raise JobError(f"references[{i}].images must list 1 to {MAX_IMAGES_PER_PERSON} paths.")
        refs.append(Reference(pid, [_path(p, f"references[{i}].images[]") for p in images]))
    items: List[Item] = []
    seen_items = set()
    for i, it in enumerate(items_in):
        if not isinstance(it, dict):
            raise JobError(f"items[{i}] must be an object.")
        iid = _text(it.get("id"), f"items[{i}].id")
        if iid in seen_items:
            raise JobError(f"items lists {iid} twice.")
        seen_items.add(iid)
        frames_in = it.get("frames")
        if not isinstance(frames_in, list) or len(frames_in) > MAX_FRAMES_PER_ITEM:
            raise JobError(f"items[{i}].frames must be a list of at most {MAX_FRAMES_PER_ITEM}.")
        frames = []
        for f in frames_in:
            if not isinstance(f, dict):
                raise JobError(f"items[{i}].frames[] must be objects.")
            frames.append(Frame(_path(f.get("path"), f"items[{i}].frames[].path"), _number(f.get("t", 0), f"items[{i}].frames[].t", 0, 86400)))
        items.append(Item(iid, frames))
    opts = Options()
    o = obj.get("options") or {}
    if not isinstance(o, dict):
        raise JobError("options must be an object.")
    if "match" in o:
        opts.match = _number(o["match"], "options.match", 0, 1)
    if "maybe" in o:
        opts.maybe = _number(o["maybe"], "options.maybe", 0, 1)
    if "minScore" in o:
        opts.min_score = _number(o["minScore"], "options.minScore", 0, 1)
    if "minFacePx" in o:
        opts.min_face_px = int(_number(o["minFacePx"], "options.minFacePx", 8, 1000))
    if opts.maybe > opts.match:
        raise JobError("options.maybe must not be above options.match.")
    return Job(refs, items, opts)


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    models = manifest.get("models") if isinstance(manifest, dict) else None
    if not isinstance(models, dict) or not {"detector", "recognizer"} <= set(models):
        raise ModelError(f"{path} must name a detector and a recognizer.")
    return models


def verify_models(models_dir: str, models: Dict[str, Any]) -> Dict[str, str]:
    """The path of each model file in models_dir, after checking its SHA-256 against models.json. Raises ModelError."""
    out: Dict[str, str] = {}
    for role in ("detector", "recognizer"):
        spec = models[role]
        name = spec.get("file")
        want = (spec.get("sha256") or "").lower()
        if not isinstance(name, str) or os.path.basename(name) != name or len(want) != 64:
            raise ModelError(f"models.json has no usable file name and SHA-256 for the {role}.")
        path = os.path.join(models_dir, name)
        if not os.path.isfile(path):
            raise ModelError(f"{name} is not in {models_dir}. Download it from {spec.get('url')} (see models.json).")
        got = sha256_file(path)
        if got != want:
            raise ModelError(f"{name} has SHA-256 {got}, not {want}. Refusing to load it.")
        out[role] = path
    return out


def is_clear(score: float, w: float, h: float, min_score: float, min_px: float) -> bool:
    """A detection worth looking at: sure enough, and not tiny."""
    return score >= min_score and min(w, h) >= min_px


def reference_error(clear_faces: int) -> Optional[str]:
    """Why a reference photo cannot be used, or None when it shows exactly one clear face."""
    if clear_faces == 0:
        return "no clear face found"
    if clear_faces > 1:
        return f"{clear_faces} clear faces found; the photo must show only the person"
    return None


def assign_faces(face_scores: Sequence[Dict[str, float]], opts: Options) -> Dict[str, Dict[str, Any]]:
    """
    Who is in one frame. `face_scores` has, per face found, its best similarity to each usable listed person. Each face
    is at most one person (the closest); each person keeps their best face. A face about as close to two people is only
    a "maybe". Answers { personId: { "s": similarity, "level": "match" | "maybe" } } for people at or above `maybe`.
    """
    out: Dict[str, Dict[str, Any]] = {}
    for scores in face_scores:
        ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
        if not ranked or ranked[0][1] < opts.maybe:
            continue
        pid, s = ranked[0]
        level = "match" if s >= opts.match else "maybe"
        if len(ranked) > 1 and ranked[1][1] >= opts.maybe and s - ranked[1][1] < opts.margin:
            level = "maybe"
        prev = out.get(pid)
        if prev is None or (level == "match", s) > (prev["level"] == "match", prev["s"]):
            out[pid] = {"s": s, "level": level}
    return out


def _round(x: float) -> float:
    return round(float(x), 4)


class ItemResult:
    """What one item's frames add up to. Holds similarities to listed people only, never a face's features."""

    def __init__(self, item_id: str):
        self.id = item_id
        self.frames_read = 0
        self.frames_failed = 0
        self.faces_seen = 0
        self.frames_with_faces = 0
        self.people: Dict[str, Dict[str, Any]] = {}

    def add_frame(self, t: float, faces: int, assigned: Dict[str, Dict[str, Any]]) -> None:
        self.frames_read += 1
        self.faces_seen += faces
        if faces:
            self.frames_with_faces += 1
        for pid, hit in assigned.items():
            p = self.people.setdefault(pid, {"best": 0.0, "frames": [], "maybeFrames": []})
            p["best"] = max(p["best"], hit["s"])
            (p["frames"] if hit["level"] == "match" else p["maybeFrames"]).append({"t": _round(t), "s": _round(hit["s"])})

    def add_failure(self) -> None:
        self.frames_failed += 1

    def to_json(self) -> Dict[str, Any]:
        people = []
        for pid in sorted(self.people):
            p = self.people[pid]
            people.append({
                "personId": pid,
                "best": _round(p["best"]),
                "matched": len(p["frames"]) > 0,
                "frames": sorted(p["frames"], key=lambda f: f["t"]),
                "maybeFrames": sorted(p["maybeFrames"], key=lambda f: f["t"]),
            })
        return {
            "id": self.id,
            "framesRead": self.frames_read,
            "framesFailed": self.frames_failed,
            "facesSeen": self.faces_seen,
            "framesWithFaces": self.frames_with_faces,
            "people": people,
        }
