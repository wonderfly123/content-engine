"""
The grading method of the already-approved Windandsea pro shots (using-frameio-footage conform.py / make_nlog_lut.py,
used for _cuts/graded/pro-cider-*), self-contained so nothing depends on the external drive at run time.

Nikon N-Log: Nikon's published N-Log curve -> scene linear BT.2020 -> per-clip white-balance gains -> BT.709 ->
  per-clip exposure, contrast 1.25 around middle grey -> extended-Reinhard roll-off -> Rec.709 gamma.
  Per-clip values are measured exactly as conform.measure did (keyframes at 64 px, log-average luma -> half the
  distance to 0.10 in stops, clamped -0.15..+1.0, rounded to 0.05; WB toward R/G 1.05, B/G 0.85 at strength 0.6,
  only ever cooling a warm shot). With exposure 0 and neutral WB the result is luts/nikon-nlog-to-rec709.cube
  (checked numerically: see verify()).
DJI D-Log M: luts/dji-dlogm-to-rec709.cube as-is, no per-clip correction (as in the approved shots). That cube is
  itself a hand-matched tone curve + saturation 1.2, not a DJI-published LUT.
"""
from __future__ import annotations

import math
import os
import struct
import subprocess
from typing import Dict, Tuple

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
LUTS = {"nikon-nlog": os.path.join(HERE, "luts", "nikon-nlog-to-rec709.cube"), "dji-dlogm": os.path.join(HERE, "luts", "dji-dlogm-to-rec709.cube")}
RANGE = {"nikon-nlog": "pc", "dji-dlogm": "tv"}

WHITE, GREY, CONTRAST = 14.8, 0.18, 1.25
TARGET_GEO, STOPS_RANGE, WB_TARGET, WB_STRENGTH = 0.10, (-0.15, 1.0), (1.05, 0.85), 0.6
M = np.array([[1.6605, -0.5876, -0.0728], [-0.1246, 1.1329, -0.0083], [-0.0182, -0.1006, 1.1187]])


def nlog_to_linear(v):
    code = np.asarray(v, dtype=np.float64) * 1023.0
    y = np.where(code < 452.0, (np.clip(code, 0, None) / 650.0) ** 3 - 0.0075, np.exp((code - 619.0) / 150.0))
    return np.maximum(y, 0.0)


def _shoulder(x):
    return x * (1.0 + x / (WHITE * WHITE)) / (1.0 + x)


_K = GREY / _shoulder(GREY)


def _display(x, gain):
    x = np.maximum(x, 0.0) * gain
    x = np.where(x > 0, GREY * (np.maximum(x, 1e-12) / GREY) ** CONTRAST, 0.0)
    x = np.clip(_shoulder(x) * _K, 0.0, 1.0)
    return np.where(x < 0.018, 4.5 * x, 1.099 * x ** 0.45 - 0.099)


def build_nlog(out: str, stops: float = 0.0, wb: Tuple[float, float, float] = (1.0, 1.0, 1.0), size: int = 65) -> str:
    g = np.linspace(0, 1, size)
    b, gg, r = np.meshgrid(g, g, g, indexing="ij")  # red fastest
    rgb = np.stack([nlog_to_linear(r) * wb[0], nlog_to_linear(gg) * wb[1], nlog_to_linear(b) * wb[2]], -1).reshape(-1, 3)
    out_rgb = np.clip(_display(rgb @ M.T, 2.0 ** stops), 0, 1)
    with open(out, "w") as fh:
        fh.write(f'TITLE "N-Log to Rec.709 (contrast {CONTRAST}, exposure {stops:+.2f} stops, wb {tuple(wb)})"\nLUT_3D_SIZE {size}\n')
        np.savetxt(fh, out_rgb, fmt="%.6f")
    return out


def measure_nlog(src: str, start: float, length: float) -> Tuple[float, Tuple[float, float, float], Dict[str, float]]:
    def frames(extra, vf):
        return subprocess.run(["ffmpeg", "-v", "error"] + extra + ["-ss", f"{start:.3f}", "-t", f"{length:.3f}", "-i", src, "-vf", vf,
                               "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb48le", "-"], stdin=subprocess.DEVNULL, capture_output=True).stdout
    vf = "scale=64:-2:in_range=full:out_range=full"
    raw = frames(["-skip_frame", "nokey"], vf) or frames([], "fps=2," + vf)
    v = np.frombuffer(raw[: len(raw) // 6 * 6], "<u2").reshape(-1, 3)
    if len(v) < 500:
        return 0.0, (1.0, 1.0, 1.0), {"pixels": int(len(v))}
    lin = nlog_to_linear((v >> 6) / 1023.0)
    lum = lin @ np.array([0.2627, 0.6780, 0.0593])
    geo = float(np.exp(np.mean(np.log(np.maximum(lum, 1e-3)))))
    stops = min(max(0.5 * math.log2(TARGET_GEO / geo), STOPS_RANGE[0]), STOPS_RANGE[1])
    order = np.argsort(lum, kind="stable")
    band = order[int(len(order) * 0.88):int(len(order) * 0.98)]
    band = band[v[band].max(1) < 0.93 * 65535]
    wb = (1.0, 1.0, 1.0)
    rg = bg = float("nan")
    if len(band) > 50:
        R, G, B = lin[band].sum(0)
        if G > 0 and R > 0 and B > 0:
            rg, bg = R / G, B / G
            gr = min(max((WB_TARGET[0] / rg) ** WB_STRENGTH, 0.85), 1.0)
            gb = min(max((WB_TARGET[1] / bg) ** WB_STRENGTH, 1.0), 1.5)
            wb = (round(gr, 2), 1.0, round(gb, 2))
    return round(stops * 20) / 20, wb, {"log_average": round(geo, 4), "bright_R/G": round(rg, 3), "bright_B/G": round(bg, 3), "pixels": int(len(v))}


def grade_settings(src: str, duration: float, camera: str, cube_path: str, limit: float = 0) -> Dict[str, object]:
    if camera == "dji-dlogm":
        return {"method": "approved", "lut": LUTS[camera], "exposure_stops": None, "wb_gains_rgb": None,
                "note": "fixed D-Log M LUT, no per-clip correction (as the approved shots)"}
    stops, wb, info = measure_nlog(src, 0.0, min(duration, limit) if limit else duration)
    if stops == 0.0 and wb == (1.0, 1.0, 1.0):
        lut = LUTS[camera]
    else:
        lut = build_nlog(cube_path, stops, wb)
    return {"method": "approved", "lut": lut, "exposure_stops": stops, "wb_gains_rgb": list(wb), "measured": info,
            "curve": "Nikon N-Log published curve, contrast 1.25, extended-Reinhard roll-off"}


def verify() -> float:
    """Largest difference between build_nlog(0, neutral) and the copied nikon-nlog-to-rec709.cube."""
    tmp = os.path.join(HERE, ".verify.cube")
    build_nlog(tmp, 0.0, (1.0, 1.0, 1.0), 65)
    a = np.loadtxt(tmp, skiprows=2)
    b = np.loadtxt(LUTS["nikon-nlog"], skiprows=2)
    os.remove(tmp)
    return float(np.abs(a - b).max())


if __name__ == "__main__":
    print("max difference vs copied Nikon cube:", verify())
