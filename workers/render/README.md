# Render service (Cloudflare Containers)

Cuts an edited video from library clips with ffmpeg (`render`), and makes a small web-playable copy of one clip for
a browser editor (`proxy`). The app (Vercel, no ffmpeg) POSTs a job, gets `202`, and later receives a signed callback.
Each shot is read straight from its presigned link with input seeking (`-ss` before `-i`), so a multi-GB camera original
is never downloaded whole; only the shots' segments and the result touch the container's disk, and they are removed
after every job.

- `src/index.ts`: the Worker `nekter-render` (checks the bearer secret and the job, answers 202) and `RenderRunner`, the
  Durable Object that stores each job, runs it in its container from an alarm, and sends the signed callback. A job can
  take 25 minutes, so the runner submits it and polls every 5 seconds instead of holding one long request.
- `container/server.ts`: the HTTP server inside the container (Node + Debian ffmpeg). `container/jobs.ts` runs the
  two jobs; `container/exec.ts` runs ffmpeg with time limits.
- `src/contract.ts` (jobs, validation, signing, callback body), `src/plan.ts` (frame counts, crop, tonemap, audio plan,
  every ffmpeg argument list) and `src/text.ts` (opening text and captions: wrapping, line positions, drawtext filters): pure, no Cloudflare or Node imports. Tested by `test/*.test.ts`, which `npm test` runs at the root.
- `test/local-e2e.ts`: the end-to-end check on this machine (below).

This folder has a Wrangler config (`wrangler.jsonc`), so it is deployed with Wrangler, not `cf`.

## The contract

`POST /` with `Authorization: Bearer <secret>`. JSON body with `kind`.

`kind: "render"`: an edited cut from library clips.

```
{ "kind":"render", "jobId":"<uuid>",
  "clips":[ { "url":"<https presigned GET of the ORIGINAL>", "in":<sec>, "dur":<source sec>, "speed":<number>, "cropX":<0..1|null>, "sound":<bool> } ... ],   // play order, 1..200
  "audio": { "url":"<https presigned GET of the cut's current video>" } | null,
  "text": { "value":"<1..120 chars, \n = line break>", "seconds":<0.5..10>, "x":<10..90>, "y":<5..95>,
            "sizePct":<3..14, default 7>, "widthPct":<30..95, default 88>, "color":"<#RRGGBB, default #E3A838>" } | null,                             // optional, absent = none
  "voice": { "url":"<https presigned GET of an audio-only recording>" } | null,                                      // optional, absent = none
  "captions": { "lines":[ { "from":<sec in the cut>, "to":<sec, after from>, "text":"<1..200 chars, no control chars>" } ... ],  // 1..400, any order
                "y":<5..95, default 70>, "sizePct":<3..14, default 6>, "widthPct":<30..95, default 88>, "color":"<#RRGGBB, default #E3A838>" } | null,  // optional, absent = none
  "output": { "url":"<presigned PUT>", "contentType":"video/mp4" },
  "callbackUrl":"<https>" }
```

Output: one mp4, H.264 high, 1080x1920, 30 fps, yuv420p, bt709, AAC 48 kHz stereo, `+faststart`, all metadata stripped.
Each clip contributes exactly `round(dur/speed*30)` frames (at least 1, as `lib/reels/render.ts` does). HDR sources are tonemapped
to SDR as `workers/editor/skill/scripts/render.sh` does. Sources that are not 9:16 are scaled to fill and cropped, horizontal
position from `cropX` (0.5 when null); rotation metadata is honoured. Audio: if `audio` is given, the bed is that file's audio
from 0, trimmed or padded with silence to the video length; shots with `sound:true` also contribute their own audio at their place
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

`kind: "proxy"`: a small web-playable copy of one clip.

```
{ "kind":"proxy", "jobId":"<uuid>", "source":{"url":"<presigned GET>"}, "output":{"url":"<presigned PUT>","contentType":"video/mp4"}, "callbackUrl":"<https>" }
```

Output: H.264 main, long edge 960 (keep aspect, apply rotation, even dimensions), at most 30 fps, CRF 26, a keyframe every 15 frames
(the browser editor scrubs it), AAC 96k, `+faststart`, SDR bt709, metadata stripped.

Callback: POST to `callbackUrl`, signed `X-Nekter-Signature` = hex HMAC-SHA256 of the raw request body, key `CF_RENDER_SECRET` (the same
secret as the bearer token, as in the frames service). Body

```
{ "jobId","kind","ok":true,"seconds":<float>,"sizeBytes":<int>,"width":<int>,"height":<int>,"computeSeconds":<float wall time> }
{ ...the same for kind "render", then "text":<bool>,"voice":<bool>,"captions":<bool>,"textSizePct":<number|null>,"textColor":"<#RRGGBB>"|null,
  "textWidthPct":<number|null>,"captionsWidthPct":<number|null> }
// whether the opening text / the voice-over / the captions were really applied, the size and colour the text was burned with,
// and the line width each was wrapped to
{ "jobId","kind","ok":false,"error":"<one plain sentence>" }
```

A render callback always carries `text`, `voice` and `captions` (false when the job had none), `textSizePct` / `textColor` / `textWidthPct`
(null without text) and `captionsWidthPct` (null without captions), so the app can tell a worker that applied them from an old deployed one that ignored the fields: an app that sent captions, or a
size, colour or width other than today's, counts a render whose callback does not confirm them as failed. Proxy callbacks do not have them. A callback is always sent: on success, on a bad or unreadable clip, on timeout. Links and secrets never appear in logs, errors or callbacks.

Answers: `202 { accepted: true, jobId }` once accepted, `400 { error: "<plain sentence>" }` for an invalid job (types, ranges, https-only
links with no credentials, local names or bare IPs, 1 to 200 clips, total output at most 180 s, speed above 0 and at most 2000),
`401` for a missing or wrong bearer, `405` for anything but POST, `500` while the secret is not set. A repeated `jobId` while the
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
  (`E2E_FRAME_OUT=/path/frame.jpg` also saves a frame from inside the text window). Its source clips use ffmpeg 6 or newer options, so it does not run inside the Debian image.
- `npm run typecheck` here (after `npm install`), and `docker build --platform linux/amd64 -t nekter-render .`.

Not covered locally: the container inside Cloudflare (instance sizing, the Durable Object alarm and poll loop, the inactivity timeout),
and range reads against real R2.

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
