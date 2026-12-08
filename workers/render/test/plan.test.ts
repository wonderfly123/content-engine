/** The render service's pure planning: frame counts, crop and tonemap choices, the audio plan, every ffmpeg argument list. */
import { describe, expect, it } from "vitest";
import {
  bedArgs, BT709_TAGS, concatLine, lutFilter, FONT_FILE, duckExpression, finalizeArgs, geometryFilter, hasAudioStream, keepsOwnSound, mergeWindows, mixArgs, NET_ARGS, probeArgs, proxyArgs, readSeconds,
  shotArgs, shotFrames, shotSoundArgs, sourceInfoOf, timeline, TONEMAP, type SourceInfo,
} from "../src/plan.ts";
import type { RenderClip } from "../src/contract.ts";
import { layoutCaption, layoutText, type ShotText } from "../src/text.ts";

const clip = (over: Partial<RenderClip> = {}): RenderClip => ({ url: "https://r2.example.com/a.mov?sig=1", in: 1.5, dur: 3, speed: 1, cropX: null, sound: false, ...over });
const landscape: SourceInfo = { width: 3840, height: 2160, duration: 20, fps: 29.97, hdr: false, hasAudio: true };
const hdrSource: SourceInfo = { ...landscape, hdr: true };

describe("frame counts (lib/reels/render.ts)", () => {
  it("is round(dur / speed * 30), at least 1", () => {
    expect(shotFrames(3, 1)).toBe(90);
    expect(shotFrames(3, 1.5)).toBe(60);
    expect(shotFrames(2.55, 1)).toBe(77); // 76.5 rounds up, like Math.round and render.sh's +0.5
    expect(shotFrames(4, 40)).toBe(3);
    expect(shotFrames(0.01, 2000)).toBe(1);
  });

  it("places every shot on the timeline from the frames before it", () => {
    const t = timeline([{ dur: 2, speed: 1 }, { dur: 3, speed: 1.5 }, { dur: 1, speed: 1 }]);
    expect(t.total).toBe(60 + 60 + 30);
    expect(t.shots.map((s) => s.start)).toEqual([0, 2, 4]);
    expect(t.shots.map((s) => s.seconds)).toEqual([2, 2, 1]);
  });
});

describe("picture", () => {
  it("fills 1080x1920 from the centre when there is no cropX", () => {
    expect(geometryFilter(null, landscape)).toBe("scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920");
  });

  it("crops a 9:16 window at cropX from a source wider than 9:16, as render.sh does", () => {
    expect(geometryFilter(0.3, landscape)).toBe("crop=ih*9/16:ih:(iw-ih*9/16)*0.3:0,scale=1080:1920");
    expect(geometryFilter(0, landscape)).toContain("*0:0");
    expect(geometryFilter(1, landscape)).toContain("*1:0");
  });

  it("ignores cropX for a source that is 9:16 or narrower (there is nothing to slide)", () => {
    expect(geometryFilter(0.3, { width: 1080, height: 1920 })).toBe(geometryFilter(null, landscape));
    expect(geometryFilter(0.3, { width: 1000, height: 1920 })).toBe(geometryFilter(null, landscape));
  });

  it("reads rotation, HDR and sound from ffprobe's JSON", () => {
    const probe = (v: object, extra: object[] = []) => ({ streams: [{ codec_type: "video", width: 3840, height: 2160, avg_frame_rate: "30000/1001", ...v }, ...extra], format: { duration: "12.5" } });
    expect(sourceInfoOf(probe({ color_transfer: "arib-std-b67" }))?.hdr).toBe(true);
    expect(sourceInfoOf(probe({ color_transfer: "smpte2084" }))?.hdr).toBe(true);
    expect(sourceInfoOf(probe({ color_primaries: "bt2020" }))?.hdr).toBe(true);
    expect(sourceInfoOf(probe({ color_transfer: "bt709", color_primaries: "bt709" }))?.hdr).toBe(false);
    expect(sourceInfoOf(probe({}))).toMatchObject({ width: 3840, height: 2160, duration: 12.5, hasAudio: false });
    expect(sourceInfoOf(probe({}))?.fps).toBeCloseTo(29.97, 2);
    expect(sourceInfoOf(probe({}, [{ codec_type: "audio" }]))?.hasAudio).toBe(true);
    expect(sourceInfoOf(probe({ side_data_list: [{ rotation: -90 }] }))).toMatchObject({ width: 2160, height: 3840 });
    expect(sourceInfoOf(probe({ side_data_list: [{ rotation: 180 }] }))).toMatchObject({ width: 3840, height: 2160 });
    expect(sourceInfoOf(probe({ tags: { rotate: "270" } }))).toMatchObject({ width: 2160, height: 3840 });
    expect(sourceInfoOf({ streams: [{ codec_type: "audio" }] })).toBeNull();
    expect(sourceInfoOf(null)).toBeNull();
    expect(hasAudioStream(probe({}, [{ codec_type: "audio" }]))).toBe(true);
    expect(hasAudioStream({ streams: [{ codec_type: "video" }] })).toBe(false);
  });
});

describe("shot arguments", () => {
  const args = shotArgs({ clip: clip(), info: landscape, out: "/w/seg001.mp4" });
  const at = (flag: string) => args.indexOf(flag);

  it("seeks before -i so only the needed ranges are fetched, and reads a margin past the shot", () => {
    expect(at("-ss")).toBeLessThan(at("-i"));
    expect(at("-t")).toBeLessThan(at("-i"));
    expect(args[at("-ss") + 1]).toBe("1.500");
    expect(args[at("-t") + 1]).toBe(readSeconds(clip()).toFixed(3));
    expect(args[at("-i") + 1]).toBe(clip().url);
    expect(args).toEqual(expect.arrayContaining(["-an", "-frames:v", "90"]));
  });

  it("makes one stalled range read an error, not a hang", () => {
    for (const flag of ["-reconnect", "-reconnect_streamed", "-rw_timeout", "-protocol_whitelist"]) expect(args).toContain(flag);
    expect(at("-rw_timeout")).toBeLessThan(at("-i"));
    expect(NET_ARGS[NET_ARGS.indexOf("-rw_timeout") + 1]).toBe("20000000");
    expect(probeArgs("https://x.example.com/a")).toEqual(expect.arrayContaining(NET_ARGS));
  });

  it("encodes H.264 high yuv420p, 30 fps, bt709 tagged, with the exact frame count and a clone-pad for early ends", () => {
    const vf = args[at("-vf") + 1];
    expect(vf).toBe(`setpts=PTS/1,fps=30,${geometryFilter(null, landscape)},setsar=1,tpad=stop_mode=clone:stop=-1`);
    expect(args).toEqual(expect.arrayContaining(["-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", ...BT709_TAGS, "-crf", "20"]));
    expect(args[args.length - 1]).toBe("/w/seg001.mp4");
  });

  it("tonemaps HDR sources only, after the scale", () => {
    const hdr = shotArgs({ clip: clip(), info: hdrSource, out: "o" });
    const vf = hdr[hdr.indexOf("-vf") + 1];
    expect(vf).toContain(TONEMAP);
    expect(vf.indexOf("scale=")).toBeLessThan(vf.indexOf("zscale"));
    expect(args[at("-vf") + 1]).not.toContain("zscale");
  });

  it("decodes keyframes only from speed 30 (floor, as lib/reels/render.ts), unless told not to", () => {
    expect(args).not.toContain("-skip_frame");
    expect(shotArgs({ clip: clip({ speed: 29.9 }), info: landscape, out: "o" })).not.toContain("-skip_frame");
    expect(shotArgs({ clip: clip({ speed: 30 }), info: landscape, out: "o" })).toEqual(expect.arrayContaining(["-skip_frame", "nokey"]));
    expect(shotArgs({ clip: clip({ speed: 2000 }), info: landscape, out: "o", keyframesOnly: false })).not.toContain("-skip_frame");
  });

  it("slows and speeds through setpts and keeps the frame count at 30 fps", () => {
    const fast = shotArgs({ clip: clip({ speed: 2.5, dur: 5 }), info: landscape, out: "o" });
    expect(fast[fast.indexOf("-vf") + 1]).toMatch(/^setpts=PTS\/2\.5,fps=30,/);
    expect(fast).toEqual(expect.arrayContaining(["-frames:v", "60"]));
  });

  describe("opening text", () => {
    const layout = layoutText({ value: "Day one\nof the build", seconds: 3, x: 50, y: 40 }, 10);
    const text = (shotStart: number): ShotText => ({ layout, files: ["/w/text0.txt", "/w/text1.txt"], fontFile: FONT_FILE, shotStart });
    const vfOf = (a: string[]) => a[a.indexOf("-vf") + 1];

    it("ships Nimbus Sans Bold from Debian's urw-base35 package", () => {
      expect(FONT_FILE).toBe("/usr/share/fonts/opentype/urw-base35/NimbusSans-Bold.otf");
    });

    it("burns one drawtext per line after the pad, in the same encode", () => {
      const a = shotArgs({ clip: clip(), info: landscape, out: "o", text: text(0) });
      const vf = vfOf(a);
      expect(vf.startsWith(`setpts=PTS/1,fps=30,${geometryFilter(null, landscape)},setsar=1,tpad=stop_mode=clone:stop=-1,drawtext=`)).toBe(true);
      expect(vf.match(/drawtext=/g)).toHaveLength(2);
      expect(vf).toContain("textfile='/w/text0.txt'");
      expect(vf).toContain("expansion=none");
      expect(vf).not.toMatch(/Day one|of the build/);
      expect(a).toEqual(expect.arrayContaining(["-frames:v", "90"])); // the frame count does not depend on the text
      expect(a.filter((x) => x === "-vf")).toHaveLength(1);
    });

    it("comes after the tonemap for an HDR source", () => {
      const vf = vfOf(shotArgs({ clip: clip(), info: hdrSource, out: "o", text: text(0) }));
      expect(vf.indexOf("zscale")).toBeLessThan(vf.indexOf("drawtext="));
    });

    it("offsets the window by the shot's start, and adds nothing to a shot after it", () => {
      expect(vfOf(shotArgs({ clip: clip(), info: landscape, out: "o", text: text(2) }))).toContain("enable='lt(t,1.000)'");
      expect(vfOf(shotArgs({ clip: clip(), info: landscape, out: "o", text: text(3) }))).not.toContain("drawtext");
      expect(shotArgs({ clip: clip(), info: landscape, out: "o", text: text(3) })).toEqual(shotArgs({ clip: clip(), info: landscape, out: "o" }));
    });

    it("leaves the filter chain as it was with no text", () => {
      expect(vfOf(shotArgs({ clip: clip(), info: landscape, out: "o" }))).not.toContain("drawtext");
      expect(shotArgs({ clip: clip(), info: landscape, out: "o", captions: [] })).toEqual(shotArgs({ clip: clip(), info: landscape, out: "o" }));
    });
  });

  describe("captions", () => {
    const style = { y: 70, sizePct: 6, color: "#FFFFFF" };
    const cap = (from: number, to: number, name: string, shotStart: number, shotSeconds = 3): ShotText => ({
      layout: layoutCaption({ from, to, text: "We poured it" }, style, 30), files: [`/w/${name}-0.txt`], fontFile: FONT_FILE, shotStart, shotSeconds,
    });
    const vfOf = (a: string[]) => a[a.indexOf("-vf") + 1];

    it("draws only the lines whose window overlaps the shot, each for its part, after (over) the opening text", () => {
      const text: ShotText = { layout: layoutText({ value: "Hi", seconds: 3, x: 50, y: 20 }, 30), files: ["/w/text-0.txt"], fontFile: FONT_FILE, shotStart: 3 };
      // The shot runs 3 to 6 s of the cut: a line at 1-2 s is over, 4-5 s is inside, 5.5-7 s runs past its end, 7-8 s comes later.
      const vf = vfOf(shotArgs({ clip: clip(), info: landscape, out: "o", text: { ...text, layout: { ...text.layout, until: 4 } }, captions: [cap(1, 2, "a", 3), cap(4, 5, "b", 3), cap(5.5, 7, "c", 3), cap(7, 8, "d", 3)] }));
      expect(vf.match(/drawtext=/g)).toHaveLength(3);
      expect(vf).not.toContain("/w/a-0.txt");
      expect(vf).not.toContain("/w/d-0.txt");
      expect(vf).toContain("textfile='/w/b-0.txt':expansion=none:fontsize=65:fontcolor=0xFFFFFF:x=540-text_w/2");
      expect(vf).toContain("enable='gte(t,1.000)*lt(t,2.000)'");
      expect(vf).toContain("enable='gte(t,2.500)*lt(t,4.000)'");
      expect(vf.indexOf("/w/text-0.txt")).toBeLessThan(vf.indexOf("/w/b-0.txt"));
      expect(vf).not.toContain("We poured it");
    });

    it("a line already showing when the shot starts uses the open window form", () => {
      expect(vfOf(shotArgs({ clip: clip(), info: landscape, out: "o", captions: [cap(2, 4, "x", 3)] }))).toContain("enable='lt(t,1.000)'");
    });
  });

  it("quotes a path with a single quote in the concat list", () => {
    expect(concatLine("/w/a'b.mp4")).toBe("file '/w/a'\\''b.mp4'");
  });
});

describe("the shots' own sound", () => {
  it("is kept for sound shots with an audio stream at speed 0.5 to 2, and omitted outside that", () => {
    const has = { hasAudio: true };
    expect(keepsOwnSound({ sound: true, speed: 1 }, has)).toBe(true);
    expect(keepsOwnSound({ sound: true, speed: 0.5 }, has)).toBe(true);
    expect(keepsOwnSound({ sound: true, speed: 2 }, has)).toBe(true);
    expect(keepsOwnSound({ sound: true, speed: 0.49 }, has)).toBe(false);
    expect(keepsOwnSound({ sound: true, speed: 2.01 }, has)).toBe(false);
    expect(keepsOwnSound({ sound: false, speed: 1 }, has)).toBe(false);
    expect(keepsOwnSound({ sound: true, speed: 1 }, { hasAudio: false })).toBe(false);
  });

  it("is cut from the source link, tempo-corrected, faded, and exactly as long as the picture", () => {
    const a = shotSoundArgs(clip({ speed: 1.5, dur: 3, sound: true }), 2, "/w/snd.wav");
    expect(a.indexOf("-ss")).toBeLessThan(a.indexOf("-i"));
    expect(a[a.indexOf("-t") + 1]).toBe("3.000");
    const af = a[a.indexOf("-af") + 1];
    expect(af).toContain("atempo=1.5,");
    expect(af).toContain("afade=t=out:st=1.960:d=0.04");
    expect(a.slice(-9)).toEqual(["-t", "2.0000", "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le", "/w/snd.wav"]);
    expect(shotSoundArgs(clip({ speed: 1 }), 3, "o")[shotSoundArgs(clip({ speed: 1 }), 3, "o").indexOf("-af") + 1]).not.toContain("atempo");
  });
});

describe("bed under the shots' own sound", () => {
  const gain = (windows: Array<{ start: number; seconds: number }>) => {
    const f = new Function("t", "clip", "min", `return ${duckExpression(windows)};`) as (t: number, c: (x: number, a: number, b: number) => number, m: (...n: number[]) => number) => number;
    return (t: number) => f(t, (x, a, b) => Math.min(b, Math.max(a, x)), Math.min);
  };

  it("joins windows that touch", () => {
    expect(mergeWindows([{ start: 4, seconds: 1 }, { start: 0, seconds: 2 }, { start: 2, seconds: 1 }])).toEqual([{ start: 0, end: 3 }, { start: 4, end: 5 }]);
  });

  it("is 1 with no own sound, and about -8 dB inside a window with short ramps either side", () => {
    expect(duckExpression([])).toBe("1");
    const g = gain([{ start: 2, seconds: 2 }]);
    const down = 10 ** (-8 / 20);
    expect(g(0)).toBe(1);
    expect(g(1.5)).toBe(1);
    expect(g(3)).toBeCloseTo(down, 3);
    expect(g(2)).toBeCloseTo(down, 3);
    expect(g(1.96)).toBeGreaterThan(down);
    expect(g(1.96)).toBeLessThan(1);
    expect(g(4.04)).toBeLessThan(1);
    expect(g(4.2)).toBe(1);
  });

  it("two windows give two dips", () => {
    const g = gain([{ start: 1, seconds: 1 }, { start: 5, seconds: 1 }]);
    expect([g(1.5), g(3), g(5.5)].map((x) => Math.round(x * 100))).toEqual([40, 100, 40]);
  });

  it("with no bed and no own sound is a silent AAC track of the video's length", () => {
    const a = mixArgs({ bedUrl: null, sounds: [], total: 5.1, video: "/w/joined.mp4", out: "/w/mixed.mp4" });
    expect(a).toEqual(expect.arrayContaining(["-f", "lavfi", "anullsrc=r=48000:cl=stereo", "-c:v", "copy", "-c:a", "aac", "-ar", "48000", "-ac", "2"]));
    expect(a[a.indexOf("-filter_complex") + 1]).toContain("apad=whole_dur=5.1000");
    expect(a[a.indexOf("-filter_complex") + 1]).not.toContain("amix");
  });

  it("with a bed reads its audio from 0 only (no video decode) and pads or trims it to the video", () => {
    const a = mixArgs({ bedUrl: "https://r2.example.com/cut.mp4?sig=2", sounds: [], total: 12, video: "v.mp4", out: "o.mp4" });
    const i = a.indexOf("https://r2.example.com/cut.mp4?sig=2");
    expect(a[i - 1]).toBe("-i");
    expect(a[i - 2]).toBe("-vn");
    expect(a.slice(0, i)).toEqual(expect.arrayContaining(NET_ARGS));
    expect(a[a.indexOf("-filter_complex") + 1]).toBe("[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=12.0000,atrim=0:12.0000[bed];[bed]anull[a]");
  });

  it("puts each own-sound WAV at its place on the timeline and mixes them over the lowered bed", () => {
    const a = mixArgs({
      bedUrl: "https://r2.example.com/cut.mp4", total: 10, video: "v.mp4", out: "o.mp4",
      sounds: [{ path: "/w/snd002.wav", start: 2, seconds: 2 }, { path: "/w/snd005.wav", start: 6.4, seconds: 1.5 }],
    });
    const graph = a[a.indexOf("-filter_complex") + 1];
    expect(a.filter((x) => x === "-i")).toHaveLength(4);
    expect(graph).toContain("[2:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=2000:all=1,apad=whole_dur=10.0000[s0]");
    expect(graph).toContain("adelay=6400:all=1");
    expect(graph).toContain(`volume='${duckExpression([{ start: 2, seconds: 2 }, { start: 6.4, seconds: 1.5 }])}':eval=frame`);
    expect(graph).toContain("[bed][s0][s1]amix=inputs=3:duration=longest:normalize=0,volume=0.9dB,aresample=192000,alimiter=limit=0.79:level=0,alimiter=limit=0.79:level=0,aresample=48000,atrim=0:10.0000[a]");
  });

  describe("voice-over", () => {
    const VOICE = "https://r2.example.com/voice.webm?sig=3";
    const BED = "https://r2.example.com/cut.mp4?sig=2";
    const graph = (a: string[]) => a[a.indexOf("-filter_complex") + 1];
    const VOICE_CHAIN = (n: number, t: string) =>
      `[${n}:a:0]highpass=f=90,loudnorm=I=-15:TP=-1.5:LRA=11,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${t},atrim=0:${t}`;

    it("reads the voice from 0 like the bed (audio only, with the network options)", () => {
      const a = mixArgs({ bedUrl: BED, voiceUrl: VOICE, sounds: [], total: 12, video: "v.mp4", out: "o.mp4" });
      const i = a.indexOf(VOICE);
      expect(a[i - 1]).toBe("-i");
      expect(a[i - 2]).toBe("-vn");
      expect(a.slice(a.indexOf(BED) + 1, i)).toEqual(expect.arrayContaining(NET_ARGS));
      expect(a.filter((x) => x === "-i")).toHaveLength(3);
      expect(a.slice(0, a.indexOf(VOICE))).not.toContain("-ss");
    });

    it("evens the voice out (90 Hz highpass, loudnorm -15) and pads or trims it to the cut, with a bed that drops under it", () => {
      const g = graph(mixArgs({ bedUrl: BED, voiceUrl: VOICE, sounds: [], total: 12, video: "v.mp4", out: "o.mp4" }));
      expect(g).toBe(
        [
          "[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=12.0000,atrim=0:12.0000[bed0]",
          `${VOICE_CHAIN(2, "12.0000")},asplit=2[v1][v2]`,
          "[bed0][v1]sidechaincompress=threshold=0.008:ratio=20:attack=10:release=500[bed]",
          "[bed][v2]amix=inputs=2:duration=longest:normalize=0,volume=1.5dB,aresample=192000,alimiter=limit=0.79:level=0,alimiter=limit=0.79:level=0,aresample=48000,atrim=0:12.0000[a]",
        ].join(";"),
      );
    });

    it("plays over silence when there is no bed, with nothing to duck", () => {
      const a = mixArgs({ bedUrl: null, voiceUrl: VOICE, sounds: [], total: 5, video: "v.mp4", out: "o.mp4" });
      expect(a).toEqual(expect.arrayContaining(["-f", "lavfi", "anullsrc=r=48000:cl=stereo"]));
      expect(graph(a)).toBe(
        [
          "[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=5.0000,atrim=0:5.0000[bed]",
          `${VOICE_CHAIN(2, "5.0000")}[v2]`,
          "[bed][v2]amix=inputs=2:duration=longest:normalize=0,volume=1.5dB,aresample=192000,alimiter=limit=0.79:level=0,alimiter=limit=0.79:level=0,aresample=48000,atrim=0:5.0000[a]",
        ].join(";"),
      );
      expect(graph(a)).not.toContain("sidechaincompress");
    });

    it("composes with shots that keep their own sound: they duck the bed, the voice then ducks that bed, and all are mixed", () => {
      const sounds = [{ path: "/w/snd002.wav", start: 2, seconds: 2 }];
      const a = mixArgs({ bedUrl: BED, voiceUrl: VOICE, sounds, total: 10, video: "v.mp4", out: "o.mp4" });
      const g = graph(a);
      expect(a.filter((x) => x === "-i")).toHaveLength(4);
      expect(a.indexOf("/w/snd002.wav")).toBeLessThan(a.indexOf(VOICE));
      expect(g).toContain(`,volume='${duckExpression(sounds)}':eval=frame,atrim=0:10.0000[bed0]`);
      expect(g).toContain("[2:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=2000:all=1,apad=whole_dur=10.0000[s0]");
      expect(g).toContain(`${VOICE_CHAIN(3, "10.0000")},asplit=2[v1][v2]`);
      expect(g).toContain("[bed0][v1]sidechaincompress");
      expect(g).toContain("[bed][s0][v2]amix=inputs=3:duration=longest:normalize=0,volume=1.5dB,aresample=192000,alimiter=limit=0.79:level=0,alimiter=limit=0.79:level=0,aresample=48000,atrim=0:10.0000[a]");
    });

    it("keeps the mix without a voice exactly as it was", () => {
      expect(graph(mixArgs({ bedUrl: BED, voiceUrl: null, sounds: [], total: 12, video: "v.mp4", out: "o.mp4" }))).toBe(
        graph(mixArgs({ bedUrl: BED, sounds: [], total: 12, video: "v.mp4", out: "o.mp4" })),
      );
    });
  });

  it("copies the video untouched and writes AAC 48 kHz stereo", () => {
    const a = mixArgs({ bedUrl: null, sounds: [], total: 1, video: "v.mp4", out: "o.mp4" });
    expect(a).toEqual(expect.arrayContaining(["-map", "0:v:0", "-map", "[a]", "-c:v", "copy"]));
    expect(a[a.length - 1]).toBe("o.mp4");
  });
});

describe("the delivered file", () => {
  it("is a stream copy with all metadata, the encoder tag and the SEI note removed, faststart", () => {
    const a = finalizeArgs("in.mp4", true, "out.mp4");
    expect(a).toEqual(expect.arrayContaining(["-c", "copy", "-map_metadata", "-1", "-map_metadata:s:v", "-1", "-map_metadata:s:a", "-1", "-map_chapters", "-1", "-movflags", "+faststart", "-bsf:v", "filter_units=remove_types=6"]));
    expect(finalizeArgs("in.mp4", false, "out.mp4")).not.toContain("-map_metadata:s:a");
  });
});

describe("proxy arguments", () => {
  const url = "https://r2.example.com/orig.mov?sig=3";
  const vf = (info: SourceInfo) => {
    const a = proxyArgs(url, info, "o.mp4");
    return a[a.indexOf("-vf") + 1];
  };

  it("scales the long edge to 960 with an even short edge, for landscape and portrait (rotation is applied by ffmpeg before the filters)", () => {
    expect(vf({ ...landscape, fps: 30 })).toBe("scale=960:-2,setsar=1");
    expect(vf({ ...landscape, width: 2160, height: 3840, fps: 30 })).toBe("scale=-2:960,setsar=1");
  });

  it("caps the frame rate at 30 only when the source is faster", () => {
    expect(vf({ ...landscape, fps: 59.94 })).toBe("fps=30,scale=960:-2,setsar=1");
    expect(vf({ ...landscape, fps: 29.97 })).toBe("scale=960:-2,setsar=1");
    expect(vf({ ...landscape, fps: 24 })).not.toContain("fps=");
  });

  it("tonemaps HDR to SDR bt709", () => {
    expect(vf({ ...hdrSource, fps: 30 })).toBe(`scale=960:-2,${TONEMAP.replace(/,$/, "")},setsar=1`);
    expect(proxyArgs(url, hdrSource, "o")).toEqual(expect.arrayContaining(BT709_TAGS));
  });

  it("is H.264 main, CRF 26, a keyframe every 15 frames, AAC 96k", () => {
    const a = proxyArgs(url, landscape, "o.mp4");
    expect(a).toEqual(expect.arrayContaining(["-profile:v", "main", "-crf", "26", "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", "-c:a", "aac", "-b:a", "96k", "-pix_fmt", "yuv420p"]));
    expect(a.indexOf("-i")).toBeLessThan(a.indexOf("-vf"));
    expect(a).toEqual(expect.arrayContaining(NET_ARGS));
  });

  it("has no audio mapping for a silent source", () => {
    const a = proxyArgs(url, { ...landscape, hasAudio: false }, "o.mp4");
    expect(a).toContain("-an");
    expect(a).not.toContain("0:a:0");
  });
});

describe("colour LUT on a shot", () => {
  const lut = "/w/lut1.cube";
  const vfOf = (over: Partial<Parameters<typeof shotArgs>[0]> = {}) => {
    const a = shotArgs({ clip: clip(), info: landscape, out: "o", ...over });
    return a[a.indexOf("-vf") + 1];
  };

  it("applies lut3d after the scale and crop, through 10-bit RGB, back to limited-range yuv420p, as conform.py does", () => {
    expect(vfOf({ lutFile: lut })).toBe(
      `setpts=PTS/1,fps=30,${geometryFilter(null, landscape)},format=gbrp10le,lut3d=file='${lut}',scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1,tpad=stop_mode=clone:stop=-1`,
    );
  });

  it("replaces the HDR tonemap (the LUT is the conversion from the camera's own encoding)", () => {
    const vf = vfOf({ lutFile: lut, info: hdrSource });
    expect(vf).not.toContain("zscale");
    expect(vf).toContain("lut3d=");
  });

  it("changes nothing for a shot without one, HDR or not, and keeps the frame count", () => {
    expect(vfOf()).toBe(`setpts=PTS/1,fps=30,${geometryFilter(null, landscape)},setsar=1,tpad=stop_mode=clone:stop=-1`);
    expect(vfOf({ info: hdrSource })).toContain(TONEMAP);
    const a = shotArgs({ clip: clip(), info: landscape, out: "o", lutFile: lut });
    expect(a).toEqual(expect.arrayContaining(["-frames:v", "90"]));
    expect(a).toEqual(shotArgs({ clip: clip(), info: landscape, out: "o", lutFile: lut }));
  });

  it("keeps the opening text after the LUT, so the text is not colour graded", () => {
    expect(vfOf({ lutFile: lut })).not.toContain("drawtext");
    expect(vfOf({ lutFile: lut, text: { layout: layoutText({ value: "Hi", seconds: 2, x: 50, y: 40, sizePct: 7, widthPct: 88, color: "#E3A838" }, 5), files: ["/w/text-0.txt"], fontFile: "/f.ttf", shotStart: 0 } })).toMatch(/format=yuv420p,setsar=1,tpad=stop_mode=clone:stop=-1,drawtext/);
  });

  it("refuses a path with a quote or backslash (it would end the filter's quoting)", () => {
    expect(() => lutFilter("/w/it's.cube")).toThrow();
    expect(() => lutFilter("/w/a\\b.cube")).toThrow();
    expect(lutFilter("/var/folders/x y/lut1.cube")).toContain("lut3d=file='/var/folders/x y/lut1.cube'");
  });
});

describe("the bed's start, gain and fade", () => {
  const graph = (a: string[]) => a[a.indexOf("-filter_complex") + 1];
  const base = { bedUrl: "https://r2.example.com/music.m4a?sig=1", sounds: [], total: 12, video: "v.mp4", out: "o.mp4" };
  const STEREO = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";

  it("builds the very same arguments when in, gain and fade are absent or zero", () => {
    const old = mixArgs(base);
    expect(mixArgs({ ...base, bedIn: 0, bedGainDb: 0, bedFadeOut: 0 })).toEqual(old);
    expect(mixArgs({ ...base, bedIn: undefined, bedGainDb: undefined, bedFadeOut: undefined })).toEqual(old);
  });

  it("seeks into the bed file with -ss before its -i, after the network options", () => {
    const a = mixArgs({ ...base, bedIn: 31.25 });
    const i = a.indexOf(base.bedUrl);
    expect(a.slice(i - 4, i)).toEqual(["-ss", "31.250", "-vn", "-i"]);
    expect(a.indexOf("-ss")).toBeGreaterThan(a.indexOf("-rw_timeout"));
  });

  it("applies the gain, then pads and trims to the video, then fades out so it ends exactly at the cut's end", () => {
    const g = graph(mixArgs({ ...base, bedGainDb: -6.5, bedFadeOut: 2 }));
    expect(g).toBe(`[1:a:0]${STEREO},volume=-6.5dB,apad=whole_dur=12.0000,atrim=0:12.0000,afade=t=out:st=10.0000:d=2.0000[bed];[bed]anull[a]`);
  });

  it("caps a fade longer than the cut at the cut's length", () => {
    expect(graph(mixArgs({ ...base, total: 1.5, bedFadeOut: 5 }))).toContain("afade=t=out:st=0.0000:d=1.5000");
  });

  it("fades the bed before it is ducked under a voice-over", () => {
    const g = graph(mixArgs({ ...base, voiceUrl: "https://r2.example.com/v.webm", bedFadeOut: 1 }));
    expect(g).toContain("atrim=0:12.0000,afade=t=out:st=11.0000:d=1.0000[bed0]");
    expect(g).toContain("[bed0][v1]sidechaincompress");
  });
});

describe("bedArgs: the sound bed as its own file", () => {
  const graph = (a: string[]) => a[a.indexOf("-filter_complex") + 1];
  const base = { bedUrl: "https://r2.example.com/music.m4a?sig=1", sounds: [{ path: "/w/snd001.wav", start: 1, seconds: 2 }], total: 12, video: "v.mp4", out: "/w/bed.m4a" };

  it("is the bed alone (input 0, no video, no shot's own sound) as AAC 48 kHz stereo m4a with the cut's length", () => {
    const a = bedArgs({ ...base, bedIn: 20, bedGainDb: -3, bedFadeOut: 2 });
    expect(a).not.toContain("v.mp4");
    expect(a).not.toContain("/w/snd001.wav");
    expect(a.filter((x) => x === "-i")).toHaveLength(1);
    expect(a).toEqual(expect.arrayContaining(["-ss", "20.000", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-t", "12.0000", "-map", "[a]", "-movflags", "+faststart"]));
    expect(a).not.toContain("0:v:0");
    expect(a[a.length - 1]).toBe("/w/bed.m4a");
    expect(graph(a)).toBe("[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=-3dB,apad=whole_dur=12.0000,atrim=0:12.0000,afade=t=out:st=10.0000:d=2.0000[bed];[bed]anull[a]");
  });

  it("mixes in the processed voice-over, with the bed ducked under it, and nothing else", () => {
    const g = graph(bedArgs({ ...base, voiceUrl: "https://r2.example.com/v.webm" }));
    expect(g).toContain("[1:a:0]highpass=f=90,loudnorm=I=-15:TP=-1.5:LRA=11");
    expect(g).toContain("[bed0][v1]sidechaincompress=threshold=0.008:ratio=20:attack=10:release=500[bed]");
    expect(g).toContain("[bed][v2]amix=inputs=2");
    expect(g).not.toContain("adelay");
  });

  it("is silence with neither a bed nor a voice-over", () => {
    const a = bedArgs({ ...base, bedUrl: null });
    expect(a).toEqual(expect.arrayContaining(["-f", "lavfi", "anullsrc=r=48000:cl=stereo"]));
    expect(graph(a)).toContain("[0:a:0]");
  });

  it("leaves the cut's own mix as it was (the video is input 0, the bed input 1, the shot sounds after)", () => {
    const a = mixArgs({ ...base, bedUrl: base.bedUrl });
    expect(graph(a)).toContain("[1:a:0]aresample");
    expect(graph(a)).toContain("[2:a:0]aresample");
    expect(a).toEqual(expect.arrayContaining(["-map", "0:v:0", "-c:v", "copy"]));
  });
});
