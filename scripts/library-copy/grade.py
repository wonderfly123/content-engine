"""
Log footage to Rec.709 for library copies: transfer curves, per-clip measurement, and the .cube 3D LUT ffmpeg applies.

Pipeline per pixel (all in numpy, baked into a 65^3 LUT over the camera's full-range RGB code values):
  code -> scene linear (camera curve) -> camera gamut to Rec.709 primaries -> white balance gains -> exposure gain
  -> Hable filmic tone curve (per channel, so bright string lights roll off and desaturate softly instead of clipping)
  -> saturation trim -> Rec.709 OETF -> code.

Nikon N-Log: Nikon's published N-Log formula (10-bit code values, BT.2020 primaries).
DJI D-Log M: DJI publishes no formula. Modelled as a pure log curve, lin = 0.18 * 2^((v - MID) / PER_STOP), with a
black offset; PER_STOP and MID were fitted against iPhone footage of the same event (see calibrate.py and the report).
"""
from __future__ import annotations

import json
import subprocess
from typing import Dict, List

import numpy as np

# ---- camera curves --------------------------------------------------------------------------------------------------

def nlog_to_linear(v: np.ndarray) -> np.ndarray:
    """Nikon N-Log (v = full-range code / 1023) to scene linear (0.18 = mid grey)."""
    c = v * 1023.0
    return np.where(c < 452.0, (np.clip(c, 0, None) / 650.0) ** 3 - 0.0075, np.exp((c - 619.0) / 150.0))


# Fitted (calibrate.py): mid grey code and code values per stop for D-Log M, as fractions of full range.
DLOGM = {"mid": 0.415, "per_stop": 0.080, "black_code": 0.14}


def dlogm_to_linear(v: np.ndarray, p: Dict[str, float] = DLOGM) -> np.ndarray:
    lin = 0.18 * np.power(2.0, (v - p["mid"]) / p["per_stop"])
    floor = 0.18 * 2.0 ** ((p["black_code"] - p["mid"]) / p["per_stop"])  # code value that is true black
    return lin - floor


# BT.2020 -> BT.709 linear RGB (both D65). N-Log is specified in BT.2020; D-Gamut is treated the same (close enough,
# and the saturation trim absorbs the rest).
M2020_709 = np.array([[1.6605, -0.5876, -0.0728], [-0.1246, 1.1329, -0.0083], [-0.0182, -0.1006, 1.1187]])
LUMA709 = np.array([0.2126, 0.7152, 0.0722])

CAMERAS = {
    "nikon-nlog": {"decode": nlog_to_linear, "matrix": M2020_709, "range": "pc", "sat_mult": 1.0},
    "dji-dlogm": {"decode": dlogm_to_linear, "matrix": M2020_709, "range": "tv", "sat_mult": 1.4},
}

# ---- look: what "normal footage" means here (tuned against the iPhone clips of the Hot Apple Cider event) -----------

LOOK = {
    "key": 0.38,          # target log-average scene luminance after exposure (0.18 = textbook mid grey)
    "exp_strength": 0.8,  # share of the measured exposure error that is corrected
    "exp_min_stops": -1.5,
    "exp_max_stops": 2.5,
    "wb_strength": 0.75,  # share of the measured colour cast that is removed: warm light stays a little warm
    "wb_max_ratio": 1.6,  # limit on any channel gain relative to green
    "tone_scale": 3.5,    # scene linear multiplier into the Hable curve
    "white": 11.2,        # Hable linear white point
    "gamma": 1.0,         # power on display light after the curve (<1 opens shadows and mids)
    "saturation": 1.0,
}

A, B, C, D, E, F = 0.15, 0.50, 0.10, 0.20, 0.02, 0.30


def hable(x: np.ndarray) -> np.ndarray:
    return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F


def oetf709(L: np.ndarray) -> np.ndarray:
    L = np.clip(L, 0.0, 1.0)
    return np.where(L < 0.018, 4.5 * L, 1.099 * np.power(L, 0.45) - 0.099)


def to_scene(rgb_code: np.ndarray, camera: str) -> np.ndarray:
    cam = CAMERAS[camera]
    lin = cam["decode"](rgb_code)
    return np.clip(lin @ cam["matrix"].T, -0.01, None)


def render(scene: np.ndarray, wb: np.ndarray, exposure: float, look: Dict[str, float] = LOOK, sat_mult: float = 1.0) -> np.ndarray:
    """Scene-linear 709 RGB -> display code values 0..1."""
    x = np.clip(scene * wb * exposure, 0.0, None) * look["tone_scale"]
    disp = np.clip(hable(x) / hable(look["white"]), 0.0, 1.0) ** look["gamma"]
    y = disp @ LUMA709
    disp = np.clip(y[..., None] + look["saturation"] * sat_mult * (disp - y[..., None]), 0.0, 1.0)
    return oetf709(disp)


# ---- per-clip measurement -------------------------------------------------------------------------------------------

def sample_frames(src: str, duration: float, count: int = 12, width: int = 216, rng: str = "pc", limit: float = 0) -> np.ndarray:
    """count frames spread over the clip (or its first `limit` seconds), as full-range RGB code values 0..1."""
    span = min(duration, limit) if limit else duration
    frames = []
    for i in range(count):
        t = span * (i + 0.5) / count
        cmd = ["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", src, "-frames:v", "1",
               "-vf", f"scale={width}:-2:in_range={rng}:in_color_matrix=bt709:out_range=pc,format=rgb48le", "-f", "rawvideo", "-"]
        raw = subprocess.run(cmd, capture_output=True, check=True).stdout
        a = np.frombuffer(raw, dtype="<u2").astype(np.float64) / 65535.0
        frames.append(a.reshape(-1, 3))
    return np.concatenate(frames)


def measure(code: np.ndarray, camera: str, look: Dict[str, float] = LOOK) -> Dict[str, object]:
    """White balance and exposure for one clip from its sampled pixels (code values)."""
    scene = to_scene(code, camera)
    lum = scene @ LUMA709
    ok = (lum > np.percentile(lum, 5)) & (lum < np.percentile(lum, 99))
    # White balance: iterate grey-world over near-neutral, mid-to-bright pixels (walls, white pumpkins, ceilings).
    gains = np.ones(3)
    for _ in range(4):
        s = scene * gains
        l = s @ LUMA709
        chroma = np.abs(s - l[:, None]).max(axis=1) / np.maximum(l, 1e-6)
        bright = ok & (l > np.percentile(l, 35))
        if bright.sum() < 200:
            break
        # the least coloured quarter of the mid-to-bright pixels stands in for "should be neutral"
        sel = bright & (chroma <= np.percentile(chroma[bright], 25))
        mean = s[sel].mean(axis=0)
        gains = gains * (mean[1] / mean)
    raw_gains = gains / gains[1]
    wb = np.power(raw_gains, look["wb_strength"])
    wb = np.clip(wb, 1 / look["wb_max_ratio"], look["wb_max_ratio"])
    # Exposure: log-average luminance of the white-balanced scene, ignoring the darkest 5% and the lights.
    l = (scene * wb) @ LUMA709
    geo = float(np.exp(np.mean(np.log(np.clip(l[ok], 1e-4, None)))))
    stops = np.log2(look["key"] / geo) * look["exp_strength"]
    stops = float(np.clip(stops, look["exp_min_stops"], look["exp_max_stops"]))
    # Highlight headroom: brightest 0.5% of pixels after exposure, in stops above the key.
    hi = float(np.percentile(l, 99.5)) * 2 ** stops
    return {
        "measured_log_average": round(geo, 4),
        "exposure_stops": round(stops, 3),
        "wb_measured_gains_rgb": [round(float(g), 3) for g in raw_gains],
        "wb_applied_gains_rgb": [round(float(g), 3) for g in wb],
        "p99_5_after_exposure": round(hi, 3),
        "cast_kelvin_hint": "warm" if raw_gains[2] > 1.15 else "cool" if raw_gains[2] < 0.87 else "neutral",
    }


def write_cube(path: str, camera: str, wb: List[float], stops: float, size: int = 65, look: Dict[str, float] = LOOK) -> None:
    g = np.linspace(0.0, 1.0, size)
    # .cube order: red changes fastest, then green, then blue.
    b, gg, r = np.meshgrid(g, g, g, indexing="ij")
    code = np.stack([r, gg, b], axis=-1).reshape(-1, 3)
    out = render(to_scene(code, camera), np.asarray(wb), 2.0 ** stops, look, CAMERAS[camera]["sat_mult"])
    with open(path, "w") as f:
        f.write(f"TITLE \"library copy {camera}\"\nLUT_3D_SIZE {size}\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n")
        np.savetxt(f, np.clip(out, 0, 1), fmt="%.6f")


def grade_settings(src: str, duration: float, camera: str, cube_path: str, limit: float = 0) -> Dict[str, object]:
    code = sample_frames(src, duration, rng=CAMERAS[camera]["range"], limit=limit)
    m = measure(code, camera)
    write_cube(cube_path, camera, m["wb_applied_gains_rgb"], m["exposure_stops"])
    m["lut"] = cube_path
    m["look"] = dict(LOOK)
    m["curve"] = "Nikon N-Log (published)" if camera == "nikon-nlog" else f"D-Log M fitted log curve {json.dumps(DLOGM)}"
    return m
