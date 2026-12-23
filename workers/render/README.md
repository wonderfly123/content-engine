# Render service (Cloudflare Containers)

Cuts an edited video from library clips with ffmpeg (`render`), makes a small web-playable copy of one clip for
a browser editor (`proxy`), and writes down the words in a stretch of a clip (`transcribe`, Workers AI whisper). The app
(Vercel, no ffmpeg) POSTs a job, gets `202`, and later receives a signed callback. A builder (a local agent with no public
address) leaves the callback out and polls instead ("Builder mode" below).
Each shot is read straight from its presigned link with input seeking (`-ss` before `-i`), so a multi-GB camera original
is never downloaded whole; only the shots' segments and the result touch the container's disk, and they are removed
after every job.

- `src/index.ts`: the Worker `nekter-render` (checks the bearer secret and the job, answers 202); `src/runner.ts`: `RenderRunner`, the
  Durable Object that stores each job, runs it in its container from an alarm, and sends the signed callback. A job can
  take 25 minutes, so the runner submits it and polls every 5 seconds instead of holding one long request.
- `container/server.ts`: the HTTP server inside the container (Node + Debian ffmpeg). `container/jobs.ts` runs the
  two jobs; `container/exec.ts` runs ffmpeg with time limits.
- `src/contract.ts` (jobs, validation, signing, callback body), `src/plan.ts` (frame counts, crop, tonemap, LUT, audio plan,
  every ffmpeg argument list), `src/text.ts` (opening text and captions: wrapping, line positions, drawtext filters),
  `src/report.ts` (the quality report: validation, ffmpeg lists, parsing of ffmpeg's log), `src/transcribe.ts` (the transcribe
  job: validation, ffmpeg lists, whisper's answer mapped), `src/links.ts` (link checks), `src/runtime.ts` (time limits, retries, the pool) and `src/result.ts` (the result the runner
  concludes with): pure, no Cloudflare or Node imports. Tested by `test/*.test.ts`, which `npm test` runs at the root.
- `container/shared.ts`, `container/report.ts`, `container/transcribe.ts`: the container's shared helpers, the report and the
  transcribe extraction.
- `test/local-e2e.ts`: the end-to-end check on this machine (below).

This folder has a Wrangler config (`wrangler.jsonc`), so it is deployed with Wrangler, not `cf`.

## The contract

`POST /` with `Authorization: Bearer <secret>`. JSON body with `kind`.

`kind: "render"`: an edited cut from library clips.

```
{ "kind":"render", "jobId":"<uuid>",
  "clips":[ { "url":"<https presigned GET of the ORIGINAL>", "in":<sec>, "dur":<source sec>, "speed":<number>, "cropX":<0..1|null>, "sound":<bool> } ... ],   // play order, 1..200
  "audio": { "url":"<https presigned GET of the bed file>", "in":<0..3600>, "gainDb":<-30..6>, "fadeOut":<0..5> } | null,  // in, gainDb, fadeOut optional
  "text": { "value":"<1..120 chars, \n = line break>", "seconds":<0.5..10>, "x":<10..90>, "y":<5..95>,
            "sizePct":<3..14, default 7>, "widthPct":<30..95, default 88>, "color":"<#RRGGBB, default #E3A838>" } | null,                             // optional, absent = none
  "voice": { "url":"<https presigned GET of an audio-only recording>" } | null,                                      // optional, absent = none
  "captions": { "lines":[ { "from":<sec in the cut>, "to":<sec, after from>, "text":"<1..200 chars, no control chars>" } ... ],  // 1..400, any order
                "y":<5..95, default 70>, "sizePct":<3..14, default 6>, "widthPct":<30..95, default 88>, "color":"<#RRGGBB, default #E3A838>" } | null,  // optional, absent = none
  "output": { "url":"<presigned PUT>", "contentType":"video/mp4" },
  "bedOutput": { "url":"<presigned PUT>", "contentType":"audio/mp4" },                                               // optional
  "report": { "sheets":[ { "url":"<presigned PUT>", "times":[<sec in the cut> x 1..30], "columns":<1..10> } ... ] },  // optional, 1..20 sheets
  "owner":"<1..80 of A-Za-z0-9_->",                                                                                  // optional (builder mode)
  "callbackUrl":"<https>" }                                                                                          // optional only with owner
```

Each clip may also carry `"lut": { "url":"<https presigned GET of a .cube>" }` (see "Colour LUT"). Every field after `output`, and
the three `audio` options, is optional; a job without them is built with exactly the ffmpeg arguments it always had.

Output: one mp4, H.264 high, 1080x1920, 30 fps, yuv420p, bt709, AAC 48 kHz stereo, `+faststart`, all metadata stripped.
Each clip contributes exactly `round(dur/speed*30)` frames (at least 1, as `lib/reels/render.ts` does). HDR sources are tonemapped
to SDR as `workers/editor/skill/scripts/render.sh` does. Sources that are not 9:16 are scaled to fill and cropped, horizontal
position from `cropX` (0.5 when null); rotation metadata is honoured. Audio: if `audio` is given, the bed is that file's audio
from `in` seconds (default 0), raised or lowered by `gainDb` (default 0), faded out over the last `fadeOut` seconds of the cut
(default none; capped at the cut's length), trimmed or padded with silence to the video length; shots with `sound:true` also contribute their own audio at their place
in the timeline (tempo-corrected for speed between 0.5 and 2, omitted outside that), mixed over the bed with the bed lowered
about 8 dB under them; with `audio` null and no sound shots, the file gets a silent AAC track.

Opening text (`text`): shown from 0 until `seconds` into the cut (capped to the cut's length), burned into the shot encodes (no second
encode, so the frame counts stay exact). `x` and `y` are the centre of the text block as a percentage of the frame width and height.
Bold, centred lines, no outline, shadow or box, Nimbus Sans Bold (a free Helvetica Bold clone; the house font cannot ship in a Linux
image), line height 1.25, at most `widthPct` of the frame wide (88% = 950 px by default, rounded to whole pixels), hard breaks at `\n`. `sizePct` is the font size as a percentage of the frame
width, rounded to whole pixels (7 = 76 px, today's look), `color` any `#RRGGBB` (the app only sends its palette's colours). Both are
optional and default to today's look, so a job from an app that does not know them renders exactly as before. `src/text.ts` wraps the
words with Helvetica Bold's advance widths at the job's size and draws one `drawtext` per line, reading the line from a file in the
job's scratch folder (`textfile=`, `expansion=none`), so the text never enters a filter string (quotes, `%`, `:`, `\`, commas and
emoji are drawn as they are; the font has no emoji glyphs). Validation: value 1 to 120 characters after trimming, no control character
but `\n`; seconds, x, y, sizePct and widthPct in the ranges above; color exactly `#` and six hex digits. `widthPct` is the text box
the reviewer drew: narrower puts fewer words on each line. Absent, it is 88, so older jobs wrap exactly as before.

Captions (`captions`): each line is shown from `from` to `to` seconds into the cut (capped to the cut's length), centred across the
frame with its block centred at `y` percent of the height, in the same bold font, wrapped to `widthPct` of the width (88 by default), no outline or shadow,
all lines in one size and colour. They are burned in the same shot encodes, after the opening text, so where a caption and the
opening text overlap in time and place the caption is drawn over it (the reviewer positions them; nothing is moved automatically).
Each shot draws only the lines whose window overlaps it, with the window moved into the shot's own time. Validation: 1 to 400 lines,
any order (overlapping lines are allowed and both drawn), text 1 to 200 characters after trimming with no control character at all,
`from` 0 to 180, `to` after `from` and at most 180; y, sizePct, widthPct and color as above. The app works out each line's window from
captions tied to the library clips' own seconds (`lib/reels/captions.ts`).

Voice-over (`voice`): an audio-only recording (webm/opus, m4a/aac, ogg or wav) that plays from 0 of the cut, padded with silence or
trimmed to the video length. As in `workers/editor/skill/scripts/mix.sh`, it gets a 90 Hz highpass and is evened out (loudnorm
I=-15, TP=-1.5), the bed drops under it (sidechain compressor) and comes back up, then a limiter. With no bed it plays over silence;
shots that keep their own sound are still mixed in at their places. A link without an audio stream fails the job before anything is
cut: "The voice-over recording could not be read." or "The voice-over recording has no sound."

Colour LUT (`clips[].lut`): each distinct link is downloaded once into the scratch folder (a `.cube` with a 3D table, at most 24 MB:
"A colour LUT could not be downloaded (...)." / "A colour LUT is not a usable .cube file.") and applied to that shot the way the local
pipeline does (`using-frameio-footage/scripts/conform.py`): after the scale and crop, `format=gbrp10le,lut3d=file=...`, then
`scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`. The LUT is the conversion from the camera's own encoding, so a shot with a LUT is
**not** tonemapped first (a LUT-graded N-Log clip tagged bt2020 would otherwise be tonemapped before the LUT sees it); a shot without one
is built as before. Opening text and captions are drawn after it, so they are not graded. Frame counts do not change. The result says
`luts: true` when any shot had a LUT and they were applied.

Sound bed output (`bedOutput`): after the render the cut's bed as used is also uploaded: the music after `in`, gain and fade, plus the
processed voice-over if any (the bed ducked under it as in the cut), trimmed or padded to the video length, with **no** shot's own sound and
no ducking for them. AAC 160k, 48 kHz stereo, `.m4a` (`audio/mp4`), faststart, no metadata; silence when the job has neither bed nor voice-over.
The result says `bedSizeBytes`.

Quality report (`report`): after the render, on the local output file, one ffmpeg pass runs `blackdetect` (d=0.1, pix_th=0.10),
`freezedetect` (n=-60dB, d=0.5) and `ebur128` (integrated loudness and true peak). Each sheet is one JPEG (q about 4, `image/jpeg`)
of the frames at its `times` (in the order given, each seeked on the output and clamped to its last frame), every frame scaled to 216x384,
tiled `columns` wide (the last row stays black when not full), PUT to its link. A time past the cut's length is refused when the job is
checked ("Report sheet 2 needs "times" as 1 to 30 seconds from 0 to 12.5."). The result says
`report: { black:[{from,to}], freeze:[{from,to}], lufs:<number|null>, truePeak:<number|null>, sheets:<uploaded count> }`; a freeze
still open at the end of the file runs to its end. A report or sheet that cannot be made or uploaded fails the job (the video and bed are already uploaded).

`kind: "proxy"`: a small web-playable copy of one clip.

```
{ "kind":"proxy", "jobId":"<uuid>", "source":{"url":"<presigned GET>"}, "output":{"url":"<presigned PUT>","contentType":"video/mp4"}, "callbackUrl":"<https>" }
```

Output: H.264 main, long edge 960 (keep aspect, apply rotation, even dimensions), at most 30 fps, CRF 26, a keyframe every 15 frames
(the browser editor scrubs it), AAC 96k, `+faststart`, SDR bt709, metadata stripped.

`kind: "transcribe"`: the words in a stretch of a clip.

```
{ "kind":"transcribe", "jobId":"<id>", "owner":"<owner>", "source":{ "url":"<https presigned GET>", "in":<sec >=0, default 0>, "dur":<0.3..900, default to the end> },
  "language":"<2 letters, default en>", "callbackUrl":"<https>" }        // no output; callbackUrl optional with owner
```

The container reads only the range (input seeking) and makes a mono 16 kHz 32 kbit/s mp3 of at most 900 s, and measures mean and max volume
(`volumedetect`). It hands the mp3 (base64) to the runner as its internal poll answer. The runner calls Workers AI in the same alarm step
that sees it, `env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio, language })` (binding `AI`, `"ai": { "binding": "AI" }` in
`wrangler.jsonc`, 150 s limit), and concludes with only the transcript: **the audio is never written to Durable Object storage**, a result
or a callback. Whisper's `segments[].start/end/text/words[].word/start/end` are mapped to `{from,to,text,words:[{word,from,to}]}` (spaces
trimmed, times in seconds from the start of the range, so relative to `in`; a segment with no `words` gets `[]`). Result and callback body:

```
{ "jobId","kind":"transcribe","ok":true,"seconds":<audio length>,"hasAudio":<bool>,"meanDb":<number|null>,"maxDb":<number|null>,
  "text":"<all the words>","segments":[ {"from","to","text","words":[{"word","from","to"}]} ],"computeSeconds":<float> }
```

A clip with no audio stream (or a range past its end) is `ok:true, hasAudio:false, seconds:0, text:"", segments:[]`. A whisper failure or timeout is
`ok:false` with "The transcription service could not read the audio." (not retried).

`kind: "pictures"`: text burned into copies of a carousel's clean slides (the app's Accept on Review and edit).

```
{ "kind":"pictures", "jobId":"<uuid>", "height":<566..1350, whole pixels, or 1920 for a photo Story; the width is always 1080>,
  "slides":[ { "url":"<presigned GET of the clean JPEG>",
               "text":{ "value":"<1..120 chars, \n allowed>", "x":<10..90>, "y":<5..95>, "sizePct":<3..14, default 7>, "widthPct":<30..95, default 88>, "color":"<#RRGGBB, default #E3A838>" },
               "output":{ "url":"<presigned PUT>", "contentType":"image/jpeg" } } ],   // 1 to 10 slides
  "callbackUrl":"<https>" }
```

Each slide is scaled to fill 1080 x `height` and cropped from the centre (a 4:5 slide is 1080 x 1350 already), its text laid out exactly
as the opening text is on a video (`src/text.ts`: the same wrap table, sizes in percent of the 1080 width, centred on x%, y% of the picture,
`layoutPictureText`), each line drawn from its own `textfile=`, and written as a JPEG at `-q:v 2` with every piece of metadata dropped
(`-map_metadata -1`, bitexact, so no encoder comment). One slide at a time; each is checked for its size and PUT to its link. Callback body:

```
{ "jobId","kind":"pictures","ok":true,"pictures":[ { "sizeBytes":<int>,"width":1080,"height":<int> } ],"computeSeconds":<float> }   // in slide order
```

`kind: "prepare"`: a picture the reviewer added to a carousel (an upload from their computer or a library original) made into a clean slide.

```
{ "kind":"prepare", "jobId":"<uuid>", "width":1080, "height":<566..1350 or 1920, whole pixels: the post's own shape>,
  "source":{ "url":"<presigned GET of the JPEG, PNG, HEIC/HEIF or WebP>" }, "focus":{ "x":<0..1>, "y":<0..1> },   // focus absent: the centre
  "output":{ "url":"<presigned PUT>", "contentType":"image/jpeg" }, "callbackUrl":"<https>" }
```

The source is downloaded (at most 120 MB) and its first bytes decide what it is (anything else fails with a plain sentence). A HEIC/HEIF
is decoded upright by `heif-convert` (libheif-examples, in the image); a JPEG's Exif orientation is applied by hand (`-noautorotate`, so
nothing turns twice). Then ffmpeg (local file only) scales it to fill 1080 x `height`, crops around the focus
(`crop=W:H:(iw-W)*x:(ih-H)*y`, the same as CSS `object-position` in the app's framing step), and writes a JPEG at `-q:v 2` with every
piece of metadata dropped. The result is checked for its size and PUT to its link. Callback body (the same shape as `pictures`, one picture):

```
{ "jobId","kind":"prepare","ok":true,"pictures":[ { "sizeBytes":<int>,"width":1080,"height":<int> } ],"computeSeconds":<float> }
```

A deployed version from before `prepare` refuses it with 400 (`"output" needs ... video/mp4` or `"kind" must be ...`); the app then says
the render service needs its new version.

## Shot cache and helpers (builder renders only)

A builder render (`owner` set) may give each clip `"cache": { "get":"<presigned GET>", "put":"<presigned PUT>" }` and the job
`"cacheVersion": <n>`. Both are refused on a job without `owner`, so the app's Accept renders never use them and are cut exactly as before.
The links point at the shot as a **clean graded segment** (scale/crop, LUT or tonemap, H.264 as `shotArgs`, no opening text, no captions),
at `builder/<workspaceId>/<brandId>/shots/<sha256>.mp4`. The app hashes everything that changes its pixels or frames: the source key,
in, dur, speed, cropX, the LUT key or none, 1080x1920@30 and the cache version (`lib/builder/shot-cache.ts`). The container never sees a
credential. `CACHE_VERSION` (`src/shot-cache.ts`) must equal the app's `SHOT_CACHE_VERSION` (`test/shot-cache.test.ts` checks it);
**bump both whenever shotArgs' picture settings or the image's ffmpeg change.** A job with another version is rendered without the cache.

In the container (`container/cached-shots.ts`): each cached segment is downloaded and checked (exact frame count, 1080x1920); a bad or
missing one is graded again. A graded segment is checked the same way, then PUT to its key (best effort: a failed write only means the
next render grades it again). An R2 PUT lands whole or not at all, so a key never holds part of a segment. A shot that shows opening text
or captions gets them in a second pass over the clean 1080p segment (`textPassArgs`: `setpts=N/(30*TB)`, the same drawtext filters, the
shot's own encoder settings, `-frames:v` kept); a shot without text uses the segment as it is. Shots with `sound:true` still take their
sound from the original. The final frame and size checks are unchanged. Probes and LUT downloads happen only for shots that are graded or
keep their sound.

Helpers: before such a render is submitted, its runner (`src/fanout.ts`) does a one-byte ranged GET of every segment. With
`MIN_HELPED_SHOTS` (4) or more missing, it splits them about 2 per container (longest first onto the least loaded), keeps one share,
and sends each other share as an internal `kind:"grade"` job (`<jobId>-g<n>`, same links) to the next runners in the pool. The render
is submitted at once. Its container grades its own share, then picks up the helpers' segments from the cache as they land (polling every
2 s), and grades any still missing `STEAL_AFTER_MS` (30 s) after its shots began, so a helper that fails, waits in a queue or cold-starts
only costs time. A grade job is tried once (no retries, no start waits), is dropped if not started within 3 minutes, checks the cache
before each shot, and its result is only stored. Nothing waits on a helper, so no failure can leave a job stuck. The public `POST /`
refuses `kind:"grade"`.

Timings: every render result carries `phases` (seconds: `probe`, `shots`, `assemble` (join, mix, finalize, checks), `upload` (video, bed),
`report`) and `shots: { cached, graded, helpers? }`. They are stored for builders (`GET /jobs/<id>`) and never put in a callback body,
so Accept callbacks are byte for byte what they were. Grade jobs end with `{ ok, graded, cached, failed, computeSeconds }`.

## Builder mode: no callback, poll instead

Every job may carry `owner` (1 to 80 of `A-Za-z0-9_-`; the app sends the brand id). `callbackUrl` may be left out **only when `owner` is set**
(otherwise `400 "callbackUrl" must be an https link.`). A job with no callback skips the callback stage: the runner stores the result under
`result:<jobId>` = `{ owner, kind, result, at }` for 24 hours (an index key per result and the alarm purge it; the alarm is scheduled for the
oldest expiry). Read it with the same bearer:

```
GET /jobs/<jobId>?owner=<owner>   ->   200 { "state":"queued" | "running" | "done", "result"?: <the callback body without jobId/kind, see below> }
                                       404 { "error":"No such job." }   unknown, expired, or the owner differs
                                       400 when the owner parameter is missing or malformed;  401 / 500 as for POST
```

`queued` is accepted but not yet running in a container, `running` is submitted to it, `done` carries the result (`{ ok:true, ... }` or `{ ok:false, error }`,
the same fields as the callback body minus `jobId` and `kind`). The request goes to the runner that owns the job (`runnerName(jobId, pool)`). A job with an
owner AND a callback is also visible there until its callback is delivered. A repeated `jobId` is ignored while the job is stored and while its
result is stored (24 h), so a resent job never runs twice. Anything but POST on `/` and GET on `/jobs/<id>` is `405`.

Callback: POST to `callbackUrl`, signed `X-Nekter-Signature` = hex HMAC-SHA256 of the raw request body, key `CF_RENDER_SECRET` (the same
secret as the bearer token, as in the frames service). Body

```
{ "jobId","kind","ok":true,"seconds":<float>,"sizeBytes":<int>,"width":<int>,"height":<int>,"computeSeconds":<float wall time> }
{ ...the same for kind "render", then "text":<bool>,"voice":<bool>,"captions":<bool>,"textSizePct":<number|null>,"textColor":"<#RRGGBB>"|null,
  "textWidthPct":<number|null>,"captionsWidthPct":<number|null>,
  "bedSizeBytes":<int>,"luts":true,"report":{...} }   // the last three only when the job asked for them / had LUTs
// whether the opening text / the voice-over / the captions were really applied, the size and colour the text was burned with,
// and the line width each was wrapped to
{ "jobId","kind","ok":false,"error":"<one plain sentence>" }
```

A transcribe callback has the body above. A render callback always carries `text`, `voice` and `captions` (false when the job had none), `textSizePct` / `textColor` / `textWidthPct`
(null without text) and `captionsWidthPct` (null without captions), so the app can tell a worker that applied them from an old deployed one that ignored the fields: an app that sent captions, or a
size, colour or width other than today's, counts a render whose callback does not confirm them as failed. Proxy callbacks do not have them. A callback is always sent: on success, on a bad or unreadable clip, on timeout. Links and secrets never appear in logs, errors or callbacks.

Answers: `202 { accepted: true, jobId }` once accepted, `400 { error: "<plain sentence>" }` for an invalid job (types, ranges, https-only
links with no credentials, local names or bare IPs, 1 to 200 clips, total output at most 180 s, speed above 0 and at most 2000),
`401` for a missing or wrong bearer, `405` for anything but POST (and GET `/jobs/<id>`), `500` while the secret is not set. A repeated `jobId` while the
first is still stored is accepted and ignored, so it never starts a second run.

Limits and behaviour: the whole job has 25 minutes (the container stops its ffmpeg runs at that point and the callback says
"Rendering took too long."). Shots are cut two at a time with two threads each (4 vCPU). Every ffmpeg input has reconnect options and a
20 second read timeout, so a stalled range read fails the job with an error instead of hanging. A container that fails or restarts is
asked again once (`MAX_RUN_ATTEMPTS`); a clip that cannot be read is reported at once. A callback the app answers with 5xx, or that
cannot be sent, is retried with backoff up to 6 times. With speed 30 or more only keyframes are decoded (`lib/reels/render.ts`); if a
file decodes nothing that way, the shot is read frame by frame. A shot whose source ends early is padded with its last frame so
the frame count stays exact, and the result's frame count and size are checked before upload.

Start limit: a container has 150 seconds (`START_TIMEOUT_MS`) to start and answer its health check. If it does not, the runner stops
it and tries again 30 seconds later (`START_WAIT_MS`), up to 6 times (`MAX_START_WAITS`), which rides out a slow image rollout of
15 to 20 minutes inside the app's 30-minute render timeout. These start waits do not use up `MAX_RUN_ATTEMPTS`. When they are used
up, the callback says "The render service could not start. Try again in a few minutes." Every call to the container and every
body read has its own time limit, and one alarm step is cut off after 200 seconds (`STEP_LIMIT_MS`), so a stuck call cannot hold
the runner.

## Deploy

**Builder copy.** Builder jobs (lib/builder: render_preview, transcribe) go to a separate deployment of this same code,
`nekter-render-builder`, so builders never queue behind or change the worker the app's Accept uses:
`npx wrangler deploy --env builder` (the `builder` env in wrangler.jsonc names the worker and its own container app), then
`npx wrangler secret put CF_RENDER_SECRET --env builder` with its own secret. The app reads `CF_BUILDER_RENDER_URL` and `CF_BUILDER_RENDER_SECRET` (both, or it falls back to
`CF_RENDER_URL` / `CF_RENDER_SECRET`).

The builder copy runs 6 runners, so one render can grade its missing shots on up to 6 containers at once ("Shot cache and helpers").
Containers bill only while running: a standard-4 is about $0.0001 per second at full use (4 vCPU at $0.000020, 12 GiB at $0.0000025
and 20 GB disk at $0.00000007 per unit-second, before the plan's included usage; check current Containers pricing), and each stays up
90 s idle after its last job. A fanned-out render does the same grading work as before, spread over more containers; what it adds is
each helper's start and idle tail, at most about 5 x 90 s of a mostly idle standard-4 per render (a few cents). Idle runners cost nothing.

Needs the Workers Paid plan, Docker running locally with the buildx plugin (`docker buildx version`), and a Cloudflare login
(`npx wrangler login`). Documented here, not run by the build.

```bash
cd workers/render
npm install
npx wrangler deploy                      # builds the image, prints https://nekter-render.<subdomain>.workers.dev
openssl rand -hex 32                     # the shared secret; keep it for Vercel too
npx wrangler secret put CF_RENDER_SECRET # paste it (the Worker reads it; never in a file)
npx wrangler containers list             # the container application and its state
```

Until the secret is set the Worker answers 500 to every job. The first deploy takes a few minutes before containers answer.

Worker side (`wrangler.jsonc`):

- `CF_RENDER_SECRET` (secret): the bearer token callers send and the callback's signing key.
- `RENDER_POOL_SIZE` (var, 6 in wrangler.jsonc; 2 if unset): runners working at once; each runs at most one container and one job at a time.
- `RENDER_INSTANCE` (var, default `standard-4`: 4 vCPU, 12 GiB, 20 GB disk).
- `AI` (Workers AI binding, `"ai": { "binding": "AI" }`): whisper for transcribe jobs. Billed per use on the account.

The image installs `fonts-urw-base35` for the opening text (`/usr/share/fonts/opentype/urw-base35/NimbusSans-Bold.otf`, `FONT_FILE` in
`src/plan.ts`) and its build fails if that file is missing or ffmpeg has no `drawtext` filter. The container's optional
`RENDER_FONT_FILE` names another bold font file (the local check on macOS uses it).

The container has no secrets; it is started with Internet access because ffmpeg reads and writes presigned links.
Its optional `RENDER_ALLOW_INSECURE=1` (accept http and local links) is for local checks only and is never set by the Worker.

App side (Vercel, and `.env.local` for scripts):

- `CF_RENDER_URL` = the printed workers.dev URL
- `CF_RENDER_SECRET` = the same secret. The app checks callbacks with it: header `X-Nekter-Signature`, hex HMAC-SHA256 of the raw body
  (`lib/media/worker-signature.ts` `isValidWorkerSignature`).

Logs: Workers & Pages > Containers in the dashboard, or `npx wrangler tail nekter-render`. One JSON line per finished job
(job id, kind, ok, seconds, compute seconds, error); never a link.

## Checks

- `npx vitest run workers/render`: the unit tests (also part of `npm test` at the root).
- `cd workers/render && npm run e2e` (or `node test/local-e2e.ts` with Node 23.6+): needs only local `ffmpeg` and `ffprobe`. Makes a
  4K 10-bit HEVC HLG clip, a vertical SDR clip with a tone, a sideways-stored clip and a bed, serves them with Range support, runs the real
  render and proxy jobs against those links with a local PUT sink and callback sink, and checks the results with ffprobe and a tone
  analysis of the audio (about 30 seconds). It also renders a cut with opening text and a voice-over (a 700 Hz tone in webm/opus) and checks
  the exact frame count, yellow text pixels centred where asked inside the text window and none after it, the voice tone in the
  output, and the callback's flags; that the same job spelling out size 7 and `#E3A838` gives the very same frames; and a cut over two
  blue shots with a 12% white opening text (its ink box and centre) and a near-black caption across the shot boundary (only inside its
  window, at its height, gone after it). It needs an ffmpeg with `drawtext` (Homebrew's has it) and, for the text,
  `RENDER_FONT_FILE` set to a bold font file, e.g. `RENDER_FONT_FILE="/System/Library/Fonts/Supplemental/Arial Bold.ttf" npm run e2e`
  (`E2E_FRAME_OUT=/path/frame.jpg` also saves a frame from inside the text window). It also renders a cut with a bed starting 5 s in with
  gain and fade-out, a bed output, two LUTs (identity and inverting `.cube` files it writes) and a report with two frame sheets, and checks the
  bed file's tone, gain and fade, the LUTs' pixels, the report's findings and the sheets' size and tile order; and runs a transcribe job's container half (the mp3's
  format, tone and volume, a clip with no audio, a range past the end) with whisper stubbed, since Workers AI is not available locally. Its source clips use ffmpeg 6 or newer options, so it does not run inside the Debian image.
- `npm run e2e:cache` (`node test/local-e2e-cache.ts`): the shot cache against a local GET/PUT store: a 9-shot render with text and a
  caption on an empty cache (all graded, nine clean segments written), the same again (all read from the cache, faster, the very same
  frames), one shot changed (one graded), the same cut without the cache (same frame count, the text in the same place), a render
  beside a grade job taking its segments, and a render whose helper never comes (it grades those shots after 30 s). Prints the timings.
  Uses Arial Bold on macOS unless `RENDER_FONT_FILE` is set. On a shared Mac run it through the heavy-job lock.
- `npm run typecheck` here (after `npm install`), and `docker build --platform linux/amd64 -t nekter-render .`.

Not covered locally: the container inside Cloudflare (instance sizing, the Durable Object alarm and poll loop, the inactivity timeout),
range reads against real R2, the builder-mode storage and purge, the helpers' fan-out between runners (`src/fanout.ts`) and the `GET /jobs/<id>` route (they need the Durable Object runtime), and the real whisper
call (its answer shape is mapped from the model's documented output and unit-tested with a sample).

## Using this in another app

Copy the whole `workers/render/` folder. It imports nothing from the app. Change:

- `wrangler.jsonc`: `name` (`nekter-render`), and optionally the `RenderRunner` / `RENDER_RUNNER` binding names (keep them equal in
  `src/index.ts` `Env` and the `exports` / `durable_objects` blocks), `RENDER_POOL_SIZE`, `RENDER_INSTANCE`.
- `package.json` and `package-lock.json`: `name`.
- `src/contract.ts`: `SIGNATURE_HEADER` (`X-Nekter-Signature`), if the other app's verifier expects another header name.
- Secret names: `CF_RENDER_SECRET` on the Worker (`src/index.ts` `Env`), and on the app side `CF_RENDER_URL` / `CF_RENDER_SECRET`.
- `test/contract.test.ts` imports the Nekter app's verifier (`@/lib/media/worker-signature`) and the root `vitest.config.ts` lists
  `workers/render/test/**/*.test.ts`: point the import at the new app's verifier (or drop that one test) and add the include line.
- The app must verify the callback: hex HMAC-SHA256 of the raw body with the shared secret, from `X-Nekter-Signature`.

Nothing else is app-specific: the job bodies carry presigned links, so the service never needs bucket names or keys.
