#!/usr/bin/env python3
"""
Make a smaller, high quality "library copy" of a video clip, grading flat log footage to Rec.709.

  library_copy.py <source> <output folder> [--camera nikon-nlog|dji-dlogm|auto] [--crf N] [--preset P]
                  [--max-seconds S] [--vmaf] [--name NAME]
  library_copy.py --batch <list.json> <source folder> <output folder> [--jobs 2] [--vmaf]
       list.json: [{"src": "file", "name": "out name", "camera": "auto", "max_seconds": 0}, ...]

Output: <name>.mp4 (unless the decision is "keep as is") and <name>.json (source facts, decision, grade, settings,
sizes, checks). Reads the source only; never touches the original.

Rules (see workers/optimize/target.py for the app's upload rules this follows or departs from):
  vertical -> 1080 wide (1080x1920), horizontal -> fit inside 3840x2160, never upscale; original frame rate and
  timestamps; H.264 high, 8-bit yuv420p, SDR bt709 tv range; HDR (HLG/PQ/bt2020) converted with Apple's own tone
  mapping on a Mac (apple_sdr/, hdr_route "apple" in the sidecar), else with the render worker's chain; Nikon N-Log / DJI D-Log M graded (grade_approved.py by default, grade.py with --grade rebuilt); AAC stereo audio (copied if already AAC
  stereo, else AAC 192k); upright, no rotation flag; creation date kept; location, make and model dropped; +faststart.
  "Keep as is": short side <= 1080, SDR 8-bit H.264/HEVC <= 20 Mbps, and a 4-second trial encode predicts < 30% saving.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import json
import math
import os
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import grade  # noqa: E402
import grade_approved  # noqa: E402

GRADE_METHOD = "approved"  # "approved": the method and LUTs of the approved shots (grade_approved.py); "rebuilt": grade.py

CRF = 20
PRESET = "medium"
AUDIO_BITRATE = "192k"
KEEP_MIN_SAVING = 0.30
KEEP_MAX_BITRATE = 20_000_000
TONEMAP = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
# HDR on a Mac: Apple's own tone mapping (apple_sdr/apple_sdr.swift, AVFoundation) gives SDR frames in BT.2020 primaries;
# this turns them into BT.709. Used instead of TONEMAP, which comes out redder and more saturated than the iPhone shows.
APPLE_SDR_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "apple_sdr")
APPLE_TO_709 = "colorspace=all=bt709:iall=bt2020:itrc=bt709:irange=tv:range=tv:fast=0:format=yuv420p"
_apple_build_lock = threading.Lock()
BT709 = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]
# Normal range of a finished-looking clip, from the iPhone references and graded samples (8-bit signalstats averages).
YAVG_RANGE = (45.0, 175.0)
SATAVG_RANGE = (8.0, 75.0)


def run(cmd: List[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def rate(v: Optional[str]) -> Optional[float]:
    try:
        n, d = (v or "").split("/")
        return float(n) / float(d) if float(n) > 0 and float(d) > 0 else None
    except ValueError:
        return None


# ---- probe and decide ------------------------------------------------------------------------------------------------

def probe(src: str) -> Dict[str, Any]:
    p = json.loads(run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", src], check=True).stdout)
    v = next(s for s in p["streams"] if s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic"))
    a = next((s for s in p["streams"] if s["codec_type"] == "audio" and s.get("codec_name") not in (None, "unknown")), None)
    f = p["format"]
    tags = {k.lower(): val for k, val in (f.get("tags") or {}).items()}
    rot = 0
    for sd in v.get("side_data_list") or []:
        if "rotation" in sd:
            rot = int(round(float(sd["rotation"])))
    quarter = abs(rot) % 180 == 90
    w, h = (v["height"], v["width"]) if quarter else (v["width"], v["height"])
    dur = float(f.get("duration") or v.get("duration"))
    size = int(f.get("size") or os.path.getsize(src))
    return {
        "file": os.path.basename(src), "size_bytes": size, "duration": dur, "bit_rate": int(f.get("bit_rate") or size * 8 / dur),
        "codec": v.get("codec_name"), "profile": v.get("profile"), "pix_fmt": v.get("pix_fmt"),
        "bit_depth": 10 if "10" in (v.get("pix_fmt") or "") else 8, "stored_wh": [v["width"], v["height"]], "rotation": rot,
        "width": w, "height": h, "fps": rate(v.get("avg_frame_rate")) or rate(v.get("r_frame_rate")),
        "nb_frames": int(v["nb_frames"]) if v.get("nb_frames") else None,
        "color_transfer": v.get("color_transfer"), "color_primaries": v.get("color_primaries"), "color_range": v.get("color_range"),
        "color_space": v.get("color_space"),
        "audio": None if a is None else {"codec": a.get("codec_name"), "channels": a.get("channels"), "sample_rate": a.get("sample_rate")},
        "creation_time": tags.get("creation_time"), "apple_creationdate": tags.get("com.apple.quicktime.creationdate"),
        "encoder": tags.get("encoder"), "brands": tags.get("compatible_brands"),
        "had_location": any("location" in k for k in tags), "had_device": any(k.endswith(("make", "model")) for k in tags),
    }


def is_hdr(s: Dict[str, Any]) -> bool:
    return (s["color_transfer"] or "") in ("smpte2084", "arib-std-b67") or (s["color_primaries"] or "") == "bt2020"


def flatness(src: str, s: Dict[str, Any]) -> Dict[str, float]:
    """Log footage has lifted blacks, no true whites and low saturation in its code values."""
    rng = "pc" if s["color_range"] == "pc" else "tv"
    px = grade.sample_frames(src, s["duration"], count=6, width=160, rng=rng)
    y = px @ grade.LUMA709
    return {"p0_5": float(np.percentile(y, 0.5)), "p99_5": float(np.percentile(y, 99.5)), "sat": float((px.max(1) - px.min(1)).mean())}


def detect_camera(src: str, s: Dict[str, Any], asked: str) -> Dict[str, Any]:
    if asked in grade.CAMERAS:
        return {"camera": asked, "how": "--camera"}
    if is_hdr(s) or s["bit_depth"] != 10:
        return {"camera": None, "how": "HDR or 8-bit: not a log profile"}
    maker = "nikon-nlog" if "niko" in (s["brands"] or "") else "dji-dlogm" if (s["encoder"] or "").startswith("DJI") else None
    if maker is None:
        return {"camera": None, "how": "no Nikon/DJI signature"}
    fl = flatness(src, s)
    log = fl["p0_5"] > 0.10 and fl["sat"] < 0.14
    return {"camera": maker if log else None, "how": f"{maker} signature; flatness {json.dumps({k: round(v, 3) for k, v in fl.items()})} -> {'log' if log else 'normal profile, not graded'}"}


def target_size(s: Dict[str, Any]) -> List[int]:
    w, h = s["width"], s["height"]
    if h > w:  # vertical: 1080 wide
        scale = min(1.0, 1080 / w)
    else:  # horizontal: fit inside 3840x2160 (cropped to vertical later, so keep the pixels)
        scale = min(1.0, 3840 / w, 2160 / h)
    even = lambda n: max(2, int(round(n * scale / 2)) * 2)  # noqa: E731
    return [even(w), even(h)]


def video_filter(s: Dict[str, Any], size: List[int], camera: Optional[str], cube: Optional[str]) -> str:
    w, h = size
    if camera:
        rng = grade.CAMERAS[camera]["range"]
        return (f"scale={w}:{h}:flags=lanczos:in_range={rng}:in_color_matrix=bt709:out_range=pc,format=gbrp16le,"
                f"lut3d=file='{cube}':interp=tetrahedral,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1")
    if is_hdr(s):
        return f"scale={w}:{h}:flags=lanczos,{TONEMAP},setsar=1"
    return f"scale={w}:{h}:flags=lanczos,format=yuv420p,setsar=1"


# Fast route: VideoToolbox decode + scale_vt shrink on the GPU, then the same grade / tonemap chain at the output size.
VT_PIX = {"yuv420p": "nv12", "yuvj420p": "nv12", "yuv420p10le": "p010le"}  # frame format after hwdownload
VT_ROTATE = {0: "", 90: "transpose=cclock", -90: "transpose=clock", 270: "transpose=clock", -270: "transpose=cclock",
             180: "hflip,vflip", -180: "hflip,vflip"}


def vt_eligible(s: Dict[str, Any]) -> bool:
    return s["codec"] in ("h264", "hevc") and s["pix_fmt"] in VT_PIX and s["rotation"] in VT_ROTATE


def video_filter_vt(s: Dict[str, Any], size: List[int], camera: Optional[str], cube: Optional[str]) -> str:
    """Same result as video_filter(), with the shrink done by scale_vt on the stored (pre-rotation) frame and the rotation done by hand."""
    w, h = size
    sw, sh = (h, w) if abs(s["rotation"]) % 180 == 90 else (w, h)
    pre = [f"scale_vt=w={sw}:h={sh}"] if [sw, sh] != list(s["stored_wh"]) else []
    pre += ["hwdownload", f"format={VT_PIX[s['pix_fmt']]}"]
    if is_hdr(s):  # hwdownload frames lose the colour properties zscale needs
        pre.append(f"setparams=color_primaries={s['color_primaries'] or 'bt2020'}:color_trc={s['color_transfer'] or 'arib-std-b67'}"
                   f":colorspace={s['color_space'] or 'bt2020nc'}:range=tv")
    if VT_ROTATE[s["rotation"]]:
        pre.append(VT_ROTATE[s["rotation"]])
    if camera:
        rng = grade.CAMERAS[camera]["range"]
        tail = (f"scale=in_range={rng}:in_color_matrix=bt709:out_range=pc,format=gbrp16le,"
                f"lut3d=file='{cube}':interp=tetrahedral,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1")
    elif is_hdr(s):
        tail = f"{TONEMAP},setsar=1"
    else:
        tail = "format=yuv420p,setsar=1"
    return ",".join(pre + [tail])


def audio_args(s: Dict[str, Any]) -> List[str]:
    a = s["audio"]
    if a is None:
        return ["-an"]
    if a["codec"] == "aac" and a["channels"] == 2:
        return ["-c:a", "copy"]
    return ["-c:a", "aac", "-b:a", AUDIO_BITRATE, "-ac", "2"]


def encode_cmd(src: str, dst: str, s: Dict[str, Any], vf: str, crf: int, preset: str, start: float = 0, seconds: float = 0,
               route: str = "cpu") -> List[str]:
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-loglevel", "error"]
    if start:
        cmd += ["-ss", f"{start:.3f}"]
    if route == "videotoolbox":  # -display_rotation 0 keeps the source's rotation flag off the output (the filter turns the frames)
        cmd += ["-display_rotation", "0", "-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld"]
    cmd += ["-i", src]
    if seconds:
        cmd += ["-t", f"{seconds:.3f}"]
    gop = max(1, int(round((s["fps"] or 30) * 2)))
    cmd += ["-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1", "-vf", vf, "-fps_mode", "passthrough",
            "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", str(gop), *BT709]
    if s["creation_time"]:
        cmd += ["-metadata", f"creation_time={s['creation_time']}"]
    if s["apple_creationdate"]:
        cmd += ["-metadata", f"com.apple.quicktime.creationdate={s['apple_creationdate']}"]
    return cmd + audio_args(s) + ["-movflags", "+faststart+use_metadata_tags", "-f", "mp4", dst]


# Apple route for HDR: apple_sdr renders the frames (Apple's tone mapping, rotation and shrink), ffmpeg converts the
# primaries to BT.709 and encodes with the same x264 settings; the audio comes straight from the source (second input).

def apple_sdr_bin() -> Optional[str]:
    """Path of the apple_sdr tool, built with swiftc when missing or older than its source. None off a Mac."""
    if sys.platform != "darwin":
        return None
    src, exe = os.path.join(APPLE_SDR_DIR, "apple_sdr.swift"), os.path.join(APPLE_SDR_DIR, "apple_sdr")
    with _apple_build_lock:
        if os.path.isfile(exe) and os.path.getmtime(exe) >= os.path.getmtime(src):
            return exe
        tmp = exe + f".build{os.getpid()}"
        r = run(["swiftc", "-O", "-o", tmp, src])
        if r.returncode != 0 or not os.path.isfile(tmp):
            return None
        os.replace(tmp, exe)
        return exe


def frame_timing(src: str) -> Dict[str, Any]:
    """Exact average rate (a fraction), frame count, and how far the frame times stray from that constant grid (in frames)."""
    st = json.loads(run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate,r_frame_rate",
                         "-of", "json", src], check=True).stdout)["streams"][0]
    pts = sorted(float(x) for x in run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time",
                                        "-of", "csv=p=0", src], check=True).stdout.split() if x not in ("", "N/A"))
    rate_s = st["avg_frame_rate"] if rate(st.get("avg_frame_rate")) else st["r_frame_rate"]
    r = rate(rate_s) or 30.0
    dev = max((abs(t - (pts[0] + i / r)) * r for i, t in enumerate(pts)), default=0.0)
    return {"rate": rate_s, "frames": len(pts), "max_offset_frames": round(dev, 3)}


def encode_apple(src: str, dst: str, s: Dict[str, Any], size: List[int], crf: int, preset: str, seconds: float, timing: Dict[str, Any],
                 exe: str) -> Dict[str, Any]:
    """Encode the copy from apple_sdr frames. Frames keep the source's own times when they sit on a constant grid (as iPhone
    clips do, within a tenth of a frame), so the raw pipe at the exact average rate reproduces them; a clip whose frame
    times stray more than half a frame is rendered by Apple on that constant grid instead (same duration and sync)."""
    w, h = size
    vfr = timing["max_offset_frames"] > 0.5
    tool = [exe, src, str(w), str(h)] + (["--seconds", f"{seconds:.3f}"] if seconds else []) + (["--cfr", timing["rate"]] if vfr else [])
    gop = max(1, int(round((s["fps"] or 30) * 2)))
    cmd = ["ffmpeg", "-hide_banner", "-y", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "nv12", "-video_size", f"{w}x{h}", "-framerate", timing["rate"], "-i", "pipe:0"]
    cmd += (["-t", f"{seconds:.3f}"] if seconds else []) + ["-i", src]
    vf = f"{APPLE_TO_709},setsar=1"
    cmd += ["-map", "0:v:0", "-map", "1:a:0?", "-map_metadata", "-1", "-map_chapters", "-1", "-vf", vf, "-fps_mode", "passthrough",
            "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", str(gop), *BT709]
    if s["creation_time"]:
        cmd += ["-metadata", f"creation_time={s['creation_time']}"]
    if s["apple_creationdate"]:
        cmd += ["-metadata", f"com.apple.quicktime.creationdate={s['apple_creationdate']}"]
    cmd += audio_args(s) + ["-movflags", "+faststart+use_metadata_tags", "-f", "mp4", dst]
    with tempfile.TemporaryFile() as terr:
        p = subprocess.Popen(tool, stdout=subprocess.PIPE, stderr=terr)
        r = subprocess.run(cmd, stdin=p.stdout, capture_output=True, text=True)
        p.stdout.close()
        p.wait()
        terr.seek(0)
        tool_err = terr.read().decode(errors="replace").strip()
    frames = next((int(l.split()[1]) for l in tool_err.splitlines() if l.startswith("apple_sdr:") and l.endswith(" frames")), None)
    info = {"tool": " ".join(["apple_sdr"] + tool[2:]), "filter": vf, "rate": timing["rate"], "timing": "constant grid (Apple)" if vfr
            else "source frame times", "source_max_offset_frames": timing["max_offset_frames"], "frames_in": timing["frames"],
            "frames_out": frames}
    if p.returncode != 0 or r.returncode != 0:
        info["error"] = (tool_err[-300:] + " | " + r.stderr[-300:]).strip(" |")
    elif not seconds and not vfr and frames != timing["frames"]:
        info["error"] = f"frame count {frames} != source {timing['frames']}"
    return info


# ---- checks ----------------------------------------------------------------------------------------------------------

def detect_events(path: str, seconds: float = 0) -> Dict[str, List[str]]:
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-i", path]
    if seconds:
        cmd += ["-t", f"{seconds:.3f}"]
    cmd += ["-an", "-vf", "scale=180:-2,blackdetect=d=0.5:pix_th=0.10,freezedetect=n=0.003:d=1.0", "-f", "null", "-"]
    err = run(cmd).stderr.splitlines()
    return {"black": [l.split("]")[-1].strip() for l in err if "black_start" in l],
            "freeze": [l.split("]")[-1].strip() for l in err if "freeze_start" in l]}


def picture_stats(path: str, duration: float) -> Dict[str, float]:
    ys, ss = [], []
    for i in range(8):
        t = duration * (i + 0.5) / 8
        out = run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", path, "-frames:v", "1", "-vf", "scale=270:-2,signalstats,metadata=print:file=-", "-f", "null", "-"]).stdout
        kv = dict(l.split("=", 1) for l in out.splitlines() if "=" in l and "lavfi.signalstats" in l)
        ys.append(float(kv.get("lavfi.signalstats.YAVG", "nan")))
        ss.append(float(kv.get("lavfi.signalstats.SATAVG", "nan")))
    return {"YAVG": round(float(np.nanmean(ys)), 1), "YAVG_min": round(float(np.nanmin(ys)), 1), "SATAVG": round(float(np.nanmean(ss)), 1)}


def check(src: str, dst: str, s: Dict[str, Any], seconds: float) -> Dict[str, Any]:
    o = probe(dst)
    want = min(s["duration"], seconds) if seconds else s["duration"]
    frame = 1 / (s["fps"] or 30)
    tags = json.loads(run(["ffprobe", "-v", "error", "-show_entries", "format_tags", "-of", "json", dst]).stdout).get("format", {}).get("tags", {})
    c: Dict[str, Any] = {
        "duration_out": round(o["duration"], 3), "duration_expected": round(want, 3),
        "duration_ok": abs(o["duration"] - want) <= frame + 0.02,
        "fps_out": round(o["fps"] or 0, 3), "fps_ok": abs((o["fps"] or 0) - (s["fps"] or 0)) <= 0.005 * (s["fps"] or 1),
        "audio_ok": (o["audio"] is not None) == (s["audio"] is not None), "audio_out": o["audio"],
        "upright_ok": o["rotation"] == 0 and o["width"] == o["stored_wh"][0],
        "size_out": [o["width"], o["height"]], "pix_fmt_out": o["pix_fmt"], "codec_out": f"{o['codec']} {o['profile']}",
        "color_ok": o["color_transfer"] == "bt709" and o["color_primaries"] == "bt709",
        "metadata_ok": not any("location" in k.lower() or k.lower().endswith(("make", "model")) for k in tags),
        "creation_time_out": tags.get("creation_time"),
    }
    ev = detect_events(dst)
    if ev["black"] or ev["freeze"]:
        sev = detect_events(src, seconds)
        c["black_freeze"] = {"out": ev, "source": sev}
        c["black_freeze_ok"] = len(ev["black"]) <= len(sev["black"]) and len(ev["freeze"]) <= len(sev["freeze"])
    else:
        c["black_freeze_ok"] = True
    st = picture_stats(dst, o["duration"])
    c["picture"] = st
    c["picture_ok"] = YAVG_RANGE[0] <= st["YAVG"] <= YAVG_RANGE[1] and SATAVG_RANGE[0] <= st["SATAVG"] <= SATAVG_RANGE[1]
    c["all_ok"] = all(v for k, v in c.items() if k.endswith("_ok"))
    return c


def vmaf(dst: str, src: str, s: Dict[str, Any], vf: str, seconds: float, work: str) -> Dict[str, float]:
    """VMAF / PSNR of the copy against the same processing of the source stored losslessly (so it scores compression)."""
    ref = os.path.join(work, os.path.basename(dst) + ".ref.mkv")
    cmd = ["ffmpeg", "-v", "error", "-y", "-i", src] + (["-t", f"{seconds:.3f}"] if seconds else [])
    run(cmd + ["-map", "0:v:0", "-vf", vf, "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", ref], check=True)
    out = run(["ffmpeg", "-hide_banner", "-i", dst, "-i", ref, "-lavfi", "[0:v]settb=AVTB,setpts=N*1000[d];[1:v]settb=AVTB,setpts=N*1000[r];[d][r]libvmaf=n_threads=4:feature=name=psnr", "-f", "null", "-"]).stderr
    os.remove(ref)
    score = next((float(l.rsplit(" ", 1)[-1]) for l in out.splitlines() if "VMAF score" in l), float("nan"))
    return {"vmaf": round(score, 2)}


# ---- one clip --------------------------------------------------------------------------------------------------------

def make_copy(src: str, out_dir: str, name: str, camera: str = "auto", crf: int = CRF, preset: str = PRESET,
              max_seconds: float = 0, do_vmaf: bool = False, do_checks: bool = True, route: str = "auto") -> Dict[str, Any]:
    os.makedirs(out_dir, exist_ok=True)
    s = probe(src)
    seconds = max_seconds if max_seconds and s["duration"] > max_seconds else 0
    side: Dict[str, Any] = {"source": s, "settings": {"crf": crf, "preset": preset, "codec": "libx264 high yuv420p", "audio": " ".join(audio_args(s)),
                                                      "max_seconds": seconds or None}}
    size = target_size(s)
    cam = detect_camera(src, s, camera)
    why = [f"display {s['width']}x{s['height']} -> {size[0]}x{size[1]}" + (" (no upscale)" if size == [s["width"], s["height"]] else "")]
    why.append("HDR: render-worker tonemap" if is_hdr(s) else "SDR")
    why.append(f"grade: {cam['camera'] or 'none'} ({cam['how']})")
    dst = os.path.join(out_dir, name + ".mp4")
    cube = os.path.join(out_dir, name + ".cube") if cam["camera"] else None
    if cube:
        mod = grade_approved if GRADE_METHOD == "approved" else grade
        side["grade"] = mod.grade_settings(src, s["duration"], cam["camera"], cube, limit=seconds)
        side["grade"].setdefault("method", GRADE_METHOD)
        cube = side["grade"]["lut"]
    vf = video_filter(s, size, cam["camera"], cube)  # CPU route; also the reference for quality checks
    side["settings"]["filter"] = vf
    route = os.environ.get("LIBRARY_COPY_ROUTE", route)
    vf_vt = video_filter_vt(s, size, cam["camera"], cube) if route != "cpu" and vt_eligible(s) else None
    if vf_vt:
        side["settings"]["filter_videotoolbox"] = vf_vt
    apple_exe = apple_sdr_bin() if is_hdr(s) and os.environ.get("LIBRARY_COPY_HDR", "apple") == "apple" else None
    if apple_exe:
        why[1] = "HDR: Apple tone mapping (apple_sdr, AVFoundation), BT.2020 -> BT.709 primaries"
    # Keep-as-is test
    small = min(s["width"], s["height"]) <= 1080 and not is_hdr(s) and s["codec"] in ("h264", "hevc") and s["bit_rate"] <= KEEP_MAX_BITRATE and not cam["camera"]
    if small:
        trial = dst + ".trial.mp4"
        mid = max(0.0, s["duration"] / 2 - 2)
        run(encode_cmd(src, trial, s, vf, crf, preset, start=mid, seconds=min(4.0, s["duration"])), check=True)
        tdur = probe(trial)["duration"]
        predicted = os.path.getsize(trial) / tdur * s["duration"]
        os.remove(trial)
        saving = 1 - predicted / s["size_bytes"]
        why.append(f"small SDR clip: 4 s trial predicts {predicted / 1e6:.1f} MB vs {s['size_bytes'] / 1e6:.1f} MB ({saving:.0%} saving)")
        if saving < KEEP_MIN_SAVING:
            side.update(decision="keep as is", why=why, predicted_bytes=int(predicted), saving=round(saving, 3))
            json.dump(side, open(os.path.join(out_dir, name + ".json"), "w"), indent=1)
            return side
    t0 = time.time()
    used, fallback, checks = "cpu", None, None
    if apple_exe:
        info = encode_apple(src, dst, s, size, crf, preset, seconds, frame_timing(src), apple_exe)
        side["settings"]["apple"] = info
        if "error" in info:
            side["hdr_fallback"] = "apple route failed: " + info["error"]
        else:
            used = "apple"
            if do_checks:
                checks = check(src, dst, s, seconds)
                bad = [k for k in ("duration_ok", "fps_ok", "audio_ok", "upright_ok", "color_ok") if not checks[k]]
                if bad:
                    used, checks = "cpu", None
                    side["hdr_fallback"] = "apple output failed " + ",".join(bad)
    if vf_vt and used == "cpu":
        r = run(encode_cmd(src, dst, s, vf_vt, crf, preset, seconds=seconds, route="videotoolbox"))
        if r.returncode == 0:
            used = "videotoolbox"
            if do_checks:
                checks = check(src, dst, s, seconds)
                bad = [k for k in ("duration_ok", "fps_ok", "audio_ok", "upright_ok", "color_ok") if not checks[k]]
                if bad:
                    used, fallback, checks = "cpu", "videotoolbox output failed " + ",".join(bad), None
        else:
            fallback = "videotoolbox encode failed: " + r.stderr[-300:]
    if used == "cpu":
        r = run(encode_cmd(src, dst, s, vf, crf, preset, seconds=seconds))
        if r.returncode != 0:
            side.update(decision="failed", why=why, error=r.stderr[-600:], route="cpu", route_fallback=fallback)
            json.dump(side, open(os.path.join(out_dir, name + ".json"), "w"), indent=1)
            return side
    enc = time.time() - t0
    src_bytes = s["size_bytes"] * (seconds / s["duration"] if seconds else 1)
    side.update(decision="copy made" + (f" (first {seconds:.0f} s only)" if seconds else ""), why=why, route=used,
                encode_seconds=round(enc, 1), output_bytes=os.path.getsize(dst), source_bytes_compared=int(src_bytes),
                saving=round(1 - os.path.getsize(dst) / src_bytes, 3))
    if fallback:
        side["route_fallback"] = fallback
    if is_hdr(s):
        side["hdr_route"] = "apple" if used == "apple" else "ffmpeg-tonemap"
    if do_checks:
        side["checks"] = checks or check(src, dst, s, seconds)
    if do_vmaf and used != "apple":  # the reference is the ffmpeg filter chain, which the Apple route does not use
        side["quality"] = vmaf(dst, src, s, vf, seconds, out_dir)
    json.dump(side, open(os.path.join(out_dir, name + ".json"), "w"), indent=1)
    return side


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("source", nargs="?")
    ap.add_argument("out", nargs="?")
    ap.add_argument("--batch", nargs=3, metavar=("LIST", "SRC_DIR", "OUT_DIR"))
    ap.add_argument("--camera", default="auto", choices=["auto", "nikon-nlog", "dji-dlogm"])
    ap.add_argument("--crf", type=int, default=CRF)
    ap.add_argument("--preset", default=PRESET)
    ap.add_argument("--max-seconds", type=float, default=0)
    ap.add_argument("--name")
    ap.add_argument("--vmaf", action="store_true")
    ap.add_argument("--jobs", type=int, default=2)
    ap.add_argument("--route", default="auto", choices=["auto", "cpu", "videotoolbox"])
    ap.add_argument("--grade", default="approved", choices=["approved", "rebuilt"])
    a = ap.parse_args()
    global GRADE_METHOD
    GRADE_METHOD = a.grade
    if a.batch:
        lst, sdir, odir = a.batch
        items = json.load(open(lst))
        jobs = max(1, min(a.jobs, 2))  # at most two encodes at a time
        with cf.ThreadPoolExecutor(jobs) as ex:
            futs = {ex.submit(make_copy, os.path.join(sdir, it["src"]), odir, it["name"], it.get("camera", "auto"), a.crf, a.preset,
                              it.get("max_seconds", 0), a.vmaf): it["name"] for it in items}
            for f in cf.as_completed(futs):
                r = f.result()
                print(futs[f], r["decision"], r.get("saving"), (r.get("checks") or {}).get("all_ok"), (r.get("quality") or {}).get("vmaf"), flush=True)
        return
    if not a.source or not a.out:
        ap.error("give <source> <output folder>, or --batch")
    if not os.path.isfile(a.source):
        ap.error("source not found")
    name = a.name or os.path.splitext(os.path.basename(a.source))[0]
    r = make_copy(a.source, a.out, name, a.camera, a.crf, a.preset, a.max_seconds, a.vmaf, route=a.route)
    print(json.dumps({k: r.get(k) for k in ("decision", "why", "route", "saving", "encode_seconds")}, indent=1))


if __name__ == "__main__":
    main()
