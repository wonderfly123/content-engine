/**
 * The pure part of the render service: frame counts, the timeline, crop and tonemap choices, the audio plan,
 * and every ffmpeg argument list. No Cloudflare or Node imports, so vitest runs it as is (test/plan.test.ts)
 * and the container runs it with Node's type stripping.
 *
 * It is the cloud version of the reference renderers: workers/editor/skill/scripts/render.sh (per-shot segments,
 * HDR tonemap, crop_x, own-sound shots) and mix.sh (bed under the shots' own sound), and lib/reels/render.ts
 * (exact frame count per clip, keyframe-only decode from speed 30).
 *
 * ffmpeg reads each original straight from its presigned link: `-ss` before `-i` seeks with ranged requests, so
 * a multi-GB file is never downloaded whole; only the shots' segments and the result touch the disk.
 */
import type { RenderClip } from "./contract.ts";
import { drawtextFilters, type ShotText } from "./text.ts";

export const WIDTH = 1080;
export const HEIGHT = 1920;
export const FPS = 30;
/** The longest cut the service renders. */
export const MAX_OUTPUT_SECONDS = 180;
/** Shots encoded at once: 2 ffmpeg runs of 2 threads each fill the 4 vCPU of a standard-4 container. */
export const SHOT_CONCURRENCY = 2;
export const SHOT_THREADS = 2;
/** Input protocols ffmpeg may use: the presigned links and the files on disk. */
export const PROTOCOLS = "file,http,https,tcp,tls,crypto";
/** Nimbus Sans Bold from Debian's fonts-urw-base35, a free clone of Helvetica Bold (the Dockerfile fails the build if it is missing). */
export const FONT_FILE = "/usr/share/fonts/opentype/urw-base35/NimbusSans-Bold.otf";
/** The bed goes this many dB down while a shot's own sound plays. */
export const DUCK_DB = 8;
const DUCK_RAMP_SECONDS = 0.08;

/**
 * Network options for every ffmpeg and ffprobe input read from a link: a dropped connection is reopened (up to
 * 4 s apart), and a read that makes no progress for 20 s fails, so one stalled range read ends the job with an
 * error instead of hanging it.
 */
export const NET_ARGS: string[] = [
  "-protocol_whitelist", PROTOCOLS,
  "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "4",
  "-rw_timeout", "20000000",
];

// ---- frame counts and the timeline ------------------------------------------------------------------------------

/** Frames one shot contributes: round(dur / speed * 30), at least 1 (lib/reels/render.ts). */
export const shotFrames = (dur: number, speed: number): number => Math.max(1, Math.round((dur / speed) * FPS));

export interface TimelineShot {
  frames: number;
  /** Seconds into the cut where the shot starts. */
  start: number;
  /** Seconds the shot lasts in the cut (frames / 30). */
  seconds: number;
}

/** Where every shot sits in the cut; `total` is the frame count of the whole cut. */
export function timeline(clips: ReadonlyArray<Pick<RenderClip, "dur" | "speed">>): { shots: TimelineShot[]; total: number } {
  const shots: TimelineShot[] = [];
  let total = 0;
  for (const c of clips) {
    const frames = shotFrames(c.dur, c.speed);
    shots.push({ frames, start: total / FPS, seconds: frames / FPS });
    total += frames;
  }
  return { shots, total };
}

// ---- what the probe says about a source -----------------------------------------------------------------------------

export interface SourceInfo {
  /** Displayed size: rotation metadata applied. */
  width: number;
  height: number;
  /** Seconds, 0 when the container did not say. */
  duration: number;
  fps: number;
  /** HLG, PQ or BT.2020 primaries: needs the tonemap to SDR. */
  hdr: boolean;
  hasAudio: boolean;
}

interface ProbedStream {
  codec_type?: unknown;
  width?: unknown;
  height?: unknown;
  color_transfer?: unknown;
  color_primaries?: unknown;
  avg_frame_rate?: unknown;
  r_frame_rate?: unknown;
  side_data_list?: Array<{ rotation?: unknown }>;
  tags?: { rotate?: unknown };
}

const pixels = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 32768;

function rate(value: unknown): number {
  const [a, b] = String(value ?? "").split("/").map(Number);
  const r = b === undefined ? a : a / b;
  return Number.isFinite(r) && r > 0 && r < 1000 ? r : 0;
}

/** SourceInfo from `ffprobe -show_streams -show_format -print_format json`, or null when there is no usable video stream. */
export function sourceInfoOf(probe: unknown): SourceInfo | null {
  const p = probe as { streams?: unknown; format?: { duration?: unknown } } | null;
  if (!p || !Array.isArray(p.streams)) return null;
  const streams = p.streams as ProbedStream[];
  const v = streams.find((s) => s && s.codec_type === "video" && pixels(s.width) && pixels(s.height));
  if (!v) return null;
  const rotation = Number(v.side_data_list?.find((d) => d && d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0);
  const turns = Number.isFinite(rotation) ? ((Math.round(rotation) % 360) + 360) % 360 : 0;
  const sideways = turns === 90 || turns === 270;
  const duration = Number(p.format?.duration);
  const transfer = String(v.color_transfer ?? "");
  const primaries = String(v.color_primaries ?? "");
  return {
    width: (sideways ? v.height : v.width) as number,
    height: (sideways ? v.width : v.height) as number,
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate),
    hdr: transfer === "smpte2084" || transfer === "arib-std-b67" || primaries === "bt2020",
    hasAudio: streams.some((s) => s && s.codec_type === "audio"),
  };
}

/** Whether ffprobe's JSON lists an audio stream. */
export const hasAudioStream = (probe: unknown): boolean => {
  const streams = (probe as { streams?: unknown } | null)?.streams;
  return Array.isArray(streams) && streams.some((s: { codec_type?: unknown } | null) => s?.codec_type === "audio");
};

export const probeArgs = (url: string): string[] => ["-v", "error", ...NET_ARGS, "-print_format", "json", "-show_format", "-show_streams", url];

// ---- picture: geometry, tonemap, one shot ----------------------------------------------------------------------------

/**
 * The scale/crop that fills 1080x1920 from the displayed source. Wider than 9:16 with a cropX: a 9:16 window at that
 * horizontal position (0 left, 1 right), then scaled. Everything else (no cropX, or a source as narrow as 9:16 or
 * narrower): scaled to fill and cropped from the centre. The 0.5 default of cropX is the centre.
 */
export function geometryFilter(cropX: number | null, src: Pick<SourceInfo, "width" | "height">): string {
  const wider = src.width * 16 > src.height * 9;
  if (cropX !== null && wider) return `crop=ih*9/16:ih:(iw-ih*9/16)*${cropX}:0,scale=${WIDTH}:${HEIGHT}`;
  return `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT}`;
}

/** render.sh's HDR chain: linear light, to bt709 primaries, hable tonemap, back to bt709 limited range. */
export const TONEMAP = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,";
/**
 * A colour LUT on a shot, as the local pipeline applies it (using-frameio-footage/scripts/conform.py): the shot's picture
 * (already scaled and cropped) as 10-bit planar RGB through `lut3d`, then back to limited-range yuv420p. The LUT is the
 * conversion from the camera's own encoding, so a shot with a LUT is not tonemapped first. The matrix is bt709, as the
 * result is tagged. `file` is a scratch path the container wrote; a quote or backslash in it is refused.
 */
export function lutFilter(file: string): string {
  if (/['\\\n]/.test(file)) throw new Error("A LUT path may not hold quotes or backslashes.");
  return `format=gbrp10le,lut3d=file='${file}',scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,`;
}

/** Every segment, and so the result, is tagged bt709. */
export const BT709_TAGS = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];

/** Source seconds to read for a shot: its use plus a margin so the last frame is never cut short (render.sh). */
export const readSeconds = (c: Pick<RenderClip, "dur" | "speed">): number => c.dur + 0.2 * c.speed + 0.2;

export interface ShotInput {
  clip: RenderClip;
  info: SourceInfo;
  out: string;
  /** Scratch path of this shot's colour LUT (.cube); the LUT replaces the HDR tonemap. */
  lutFile?: string;
  /** Decode keyframes only (default: from speed 30). The container turns it off when that decodes nothing. */
  keyframesOnly?: boolean;
  /** The opening text, when this shot overlaps its window (src/text.ts); drawn after the pad, so cloned frames carry it by time. */
  text?: ShotText;
  /** Caption lines, each with its own window; drawn after (so over) the opening text. Lines off this shot draw nothing. */
  captions?: ShotText[];
}

/**
 * One shot as an H.264 segment of exactly `shotFrames` frames at 30 fps. From speed 30 only keyframes are decoded.
 * Frames are cloned at the end if the source runs out early, so the timeline never drifts. No audio.
 */
export function shotArgs({ clip, info, out, keyframesOnly = Math.floor(clip.speed) >= 30, text, captions = [], lutFile }: ShotInput): string[] {
  const frames = shotFrames(clip.dur, clip.speed);
  const skip = keyframesOnly ? ["-skip_frame", "nokey"] : [];
  const burn = burnFilters(text, captions);
  const vf = `setpts=PTS/${clip.speed},fps=${FPS},${geometryFilter(clip.cropX, info)},${lutFile ? lutFilter(lutFile) : info.hdr ? TONEMAP : ""}setsar=1,tpad=stop_mode=clone:stop=-1${burn ? `,${burn}` : ""}`;
  return [
    "-v", "error", "-y", ...skip, ...NET_ARGS, "-ss", clip.in.toFixed(3), "-t", readSeconds(clip).toFixed(3), "-i", clip.url,
    "-map", "0:v:0", "-an", "-vf", vf, "-frames:v", String(frames),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high", "-pix_fmt", "yuv420p", ...BT709_TAGS,
    "-threads", String(SHOT_THREADS), "-map_metadata", "-1", out,
  ];
}

/** The drawtext filters of the opening text and then the captions for one shot, joined with commas; "" when none shows on it. */
export const burnFilters = (text: ShotText | undefined, captions: ShotText[] = []): string => [...(text ? [text] : []), ...captions].map(drawtextFilters).filter(Boolean).join(",");

/**
 * The shot cache's second pass (builder renders, README "Shot cache"): the opening text and captions drawn onto a clean
 * graded 1080x1920 segment, re-encoded with the shot's own settings. `setpts` numbers the frames from 0 at 30 fps, so the
 * text's windows are in the same shot time as when it is burned in the first pass; `-frames:v` keeps the count exact.
 */
export function textPassArgs(input: string, out: string, frames: number, burn: string): string[] {
  return [
    "-v", "error", "-y", "-i", input, "-map", "0:v:0", "-an", "-vf", `setpts=N/(${FPS}*TB),${burn}`, "-frames:v", String(frames),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high", "-pix_fmt", "yuv420p", ...BT709_TAGS,
    "-threads", String(SHOT_THREADS), "-map_metadata", "-1", out,
  ];
}

export function concatArgs(list: string, out: string): string[] {
  return ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-map_metadata", "-1", out];
}

/** One line of the concat list: single quotes escaped for ffmpeg's list syntax. */
export const concatLine = (file: string): string => `file '${file.replace(/'/g, "'\\''")}'`;

// ---- sound -------------------------------------------------------------------------------------------------------

/** A shot whose own sound plays: asked for, its source has sound, and its speed can be corrected (0.5 to 2). */
export const keepsOwnSound = (clip: Pick<RenderClip, "sound" | "speed">, info: Pick<SourceInfo, "hasAudio">): boolean =>
  clip.sound && info.hasAudio && clip.speed >= 0.5 && clip.speed <= 2;

/** A shot's own sound as a 48 kHz stereo WAV exactly as long as its picture, tempo-corrected for its speed. */
export function shotSoundArgs(clip: RenderClip, seconds: number, out: string): string[] {
  const fadeOut = Math.max(0, seconds - 0.04).toFixed(3);
  const tempo = clip.speed === 1 ? "" : `atempo=${clip.speed},`;
  return [
    "-v", "error", "-y", ...NET_ARGS, "-ss", clip.in.toFixed(3), "-t", clip.dur.toFixed(3), "-i", clip.url, "-vn", "-map", "0:a:0",
    "-af", `aresample=48000,${tempo}afade=t=in:d=0.03,afade=t=out:st=${fadeOut}:d=0.04,apad`,
    "-t", seconds.toFixed(4), "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le", out,
  ];
}

export interface SoundWindow {
  /** Seconds into the cut. */
  start: number;
  seconds: number;
}

/** Windows that touch or overlap joined into one, in time order. */
export function mergeWindows(windows: ReadonlyArray<SoundWindow>): Array<{ start: number; end: number }> {
  const sorted = windows.map((w) => ({ start: w.start, end: w.start + w.seconds })).sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const w of sorted) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end + 1e-6) last.end = Math.max(last.end, w.end);
    else merged.push({ ...w });
  }
  return merged;
}

/**
 * The bed's gain over time as an ffmpeg `volume` expression (evaluated per frame): 1, going down DUCK_DB over a
 * short ramp into every window of own sound and back up after it.
 */
export function duckExpression(windows: ReadonlyArray<SoundWindow>): string {
  const merged = mergeWindows(windows);
  if (merged.length === 0) return "1";
  const r = DUCK_RAMP_SECONDS;
  const depth = (1 - 10 ** (-DUCK_DB / 20)).toFixed(4);
  const ramps = merged.map((w) => `clip((t-${(w.start - r).toFixed(3)})/${r},0,1)*clip((${(w.end + r).toFixed(3)}-t)/${r},0,1)`);
  return `1-${depth}*min(1,${ramps.join("+")})`;
}

export interface MixInput {
  /** The bed link, or null for silence under the shots' own sound. */
  bedUrl: string | null;
  /** Seconds into the bed file where the cut starts (absent: 0). */
  bedIn?: number;
  /** Gain on the bed in dB (absent: 0). */
  bedGainDb?: number;
  /** The bed fades out over this many seconds at the end of the cut (absent: no fade). */
  bedFadeOut?: number;
  /** Local WAVs of the shots that keep their own sound, with where each sits in the cut. */
  sounds: Array<{ path: string; start: number; seconds: number }>;
  /** The voice-over link (audio only): plays from 0, padded or trimmed to the cut, and the bed drops under it. */
  voiceUrl?: string | null;
  /** Seconds of the cut. */
  total: number;
  /** The video with no audio (the concatenated segments). Unused by bedArgs. */
  video: string;
  out: string;
}

const STEREO = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";

/**
 * The limiter at the end of every mix, after `gainDb` of make-up gain. ffmpeg's alimiter auto-levels by default (level=1):
 * it scales its output by 1/limit, back up to 0 dBFS, so loud voice came out near 0 dBTP. That scaling is now the make-up
 * gain in front of the limiter (1.5 dB for the old 0.84, 0.9 dB for the old 0.9), so loudness is unchanged and only the
 * peaks move. level=0 keeps the gain; working at 4x the sample rate catches the peaks between samples, -2 dBFS leaves room
 * for the AAC encode, and a second pass catches what the first lets through on hard-driven voice. On the WME talking cuts
 * pushed 4 dB too hot, true peak stays at -1.3 dBTP or lower.
 */
export const limiter = (gainDb: number): string =>
  `volume=${gainDb}dB,aresample=192000,alimiter=limit=0.79:level=0,alimiter=limit=0.79:level=0,aresample=48000`;

/**
 * Lays the sound under the video: the video copied untouched, AAC 48 kHz stereo (finalizeArgs then writes the delivered
 * file). The bed is the link's audio from 0 trimmed or padded with silence to the video's length;
 * shots with their own sound are mixed in at their places, with the bed lowered under them. With no bed and no such
 * shots the audio track is silence. A voice-over (workers/editor/skill/scripts/mix.sh: highpass 90 Hz, loudnorm I=-15,
 * sidechaincompress on the bed, a limiter) starts at 0, padded or trimmed to the video; the bed, not the shots' own
 * sound, drops under it, and with no bed it plays over silence.
 */
export function mixArgs(m: MixInput): string[] {
  const { inputs, chains } = mixGraph(m, true);
  const t = m.total.toFixed(4);
  return [
    "-v", "error", "-y", ...inputs, "-filter_complex", chains, "-map", "0:v:0", "-map", "[a]",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", "-t", t, "-map_metadata", "-1", m.out,
  ];
}

/**
 * The cut's sound bed as used, as its own AAC m4a: the bed after its start, gain and fade, the processed voice-over if
 * any (so the bed under the voice is ducked as in the cut), trimmed or padded to the video length. No shot's own sound
 * goes in (`m.sounds` is ignored); with neither bed nor voice it is silence.
 */
export function bedArgs(m: MixInput): string[] {
  const { inputs, chains } = mixGraph({ ...m, sounds: [] }, false);
  const t = m.total.toFixed(4);
  return [
    "-v", "error", "-y", ...inputs, "-filter_complex", chains, "-map", "[a]",
    "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", "-t", t, "-map_metadata", "-1", "-movflags", "+faststart", m.out,
  ];
}

/** The inputs and the filter graph shared by the mix and the bed. With the video, it is input 0 and the bed is input 1. */
function mixGraph(m: MixInput, withVideo: boolean): { inputs: string[]; chains: string } {
  const t = m.total.toFixed(4);
  const at = withVideo ? 1 : 0;
  const inputs: string[] = withVideo ? ["-i", m.video] : [];
  if (m.bedUrl) inputs.push(...NET_ARGS, ...(m.bedIn ? ["-ss", m.bedIn.toFixed(3)] : []), "-vn", "-i", m.bedUrl);
  else inputs.push("-f", "lavfi", "-t", t, "-i", "anullsrc=r=48000:cl=stereo");
  for (const s of m.sounds) inputs.push("-i", s.path);
  const voiceIndex = at + 1 + m.sounds.length;
  if (m.voiceUrl) inputs.push(...NET_ARGS, "-vn", "-i", m.voiceUrl);
  const gain = m.bedGainDb ? `,volume=${m.bedGainDb}dB` : "";
  const duck = m.sounds.length > 0 ? `,volume='${duckExpression(m.sounds)}':eval=frame` : "";
  const fade = m.bedFadeOut && m.bedFadeOut > 0 ? bedFade(m.bedFadeOut, m.total) : "";
  const ducksUnderVoice = !!m.voiceUrl && !!m.bedUrl;
  const chains = [`[${at}:a:0]${STEREO}${gain},apad=whole_dur=${t}${duck},atrim=0:${t}${fade}${ducksUnderVoice ? "[bed0]" : "[bed]"}`];
  const labels = ["[bed]"];
  m.sounds.forEach((s, i) => {
    const ms = Math.round(s.start * 1000);
    chains.push(`[${i + at + 1}:a:0]${STEREO},adelay=${ms}:all=1,apad=whole_dur=${t}[s${i}]`);
    labels.push(`[s${i}]`);
  });
  if (m.voiceUrl) {
    // With a bed the voice is split: one copy is mixed in, the other drives the bed's compressor.
    const voice = `[${voiceIndex}:a:0]highpass=f=90,loudnorm=I=-15:TP=-1.5:LRA=11,${STEREO},apad=whole_dur=${t},atrim=0:${t}`;
    chains.push(ducksUnderVoice ? `${voice},asplit=2[v1][v2]` : `${voice}[v2]`);
    if (ducksUnderVoice) chains.push("[bed0][v1]sidechaincompress=threshold=0.008:ratio=20:attack=10:release=500[bed]");
    labels.push("[v2]");
    chains.push(`${labels.join("")}amix=inputs=${labels.length}:duration=longest:normalize=0,${limiter(1.5)},atrim=0:${t}[a]`);
  } else chains.push(labels.length === 1 ? `[bed]anull[a]` : `${labels.join("")}amix=inputs=${labels.length}:duration=longest:normalize=0,${limiter(0.9)},atrim=0:${t}[a]`);
  return { inputs, chains: chains.join(";") };
}

/** The bed's closing fade as a filter (with its leading comma): `seconds` long, ending exactly at the end of the cut. */
function bedFade(seconds: number, total: number): string {
  const d = Math.min(seconds, total);
  return `,afade=t=out:st=${(total - d).toFixed(4)}:d=${d.toFixed(4)}`;
}

/**
 * The delivered file: a stream copy of `input` with every kind of metadata dropped (global, per stream, chapters, the
 * encoder tag, the SEI note x264 writes into the video) and `+faststart`. What the mp4 format itself needs stays:
 * its brands, language `und`, handler names.
 */
export function finalizeArgs(input: string, hasAudio: boolean, out: string): string[] {
  return [
    "-v", "error", "-y", "-i", input, "-map", "0:v:0", ...(hasAudio ? ["-map", "0:a:0"] : []), "-c", "copy", "-bsf:v", "filter_units=remove_types=6",
    "-map_metadata", "-1", "-map_metadata:s:v", "-1", ...(hasAudio ? ["-map_metadata:s:a", "-1"] : []), "-map_chapters", "-1", "-fflags", "+bitexact",
    "-movflags", "+faststart", out,
  ];
}

/** Counts the video packets (one per frame) and reads the size of a finished file. */
export const checkArgs = (file: string): string[] => [
  "-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=width,height,nb_read_packets:format=duration", "-print_format", "json", file,
];

// ---- proxy -------------------------------------------------------------------------------------------------------

export const PROXY_LONG_EDGE = 960;
export const PROXY_FPS_MAX = 30;
export const PROXY_KEYFRAME_EVERY = 15;
export const PROXY_CRF = 26;

/**
 * A small web-playable copy for the browser editor: H.264 main, long edge 960 (rotation applied by ffmpeg before the
 * filters, even sizes), at most 30 fps, a keyframe every 15 frames so scrubbing is quick, AAC 96k, HDR tonemapped to
 * SDR bt709. The source streams through ffmpeg from its link. finalizeArgs then writes the delivered file.
 */
export function proxyArgs(url: string, info: SourceInfo, out: string): string[] {
  const edge = PROXY_LONG_EDGE;
  const scale = info.width >= info.height ? `scale=${edge}:-2` : `scale=-2:${edge}`;
  const vf = [info.fps > PROXY_FPS_MAX + 0.01 ? `fps=${PROXY_FPS_MAX}` : "", scale, info.hdr ? TONEMAP.replace(/,$/, "") : "", "setsar=1"].filter(Boolean).join(",");
  return [
    "-v", "error", "-y", ...NET_ARGS, "-i", url, "-map", "0:v:0", ...(info.hasAudio ? ["-map", "0:a:0"] : []),
    "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", String(PROXY_CRF), "-profile:v", "main", "-pix_fmt", "yuv420p", ...BT709_TAGS,
    "-g", String(PROXY_KEYFRAME_EVERY), "-keyint_min", String(PROXY_KEYFRAME_EVERY), "-sc_threshold", "0", "-threads", "4",
    ...(info.hasAudio ? ["-c:a", "aac", "-b:a", "96k", "-ac", "2", "-ar", "48000"] : ["-an"]),
    "-map_metadata", "-1", out,
  ];
}
