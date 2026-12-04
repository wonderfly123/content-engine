# Frames service (Cloudflare Containers)

Makes the pictures a video needs before AI tagging: a contact sheet (6 frames tiled 3x2, or 12 tiled 4x3 over
20 seconds) and a 540 px thumbnail, read straight from the presigned R2 link with ffmpeg. Same contract as the
Modal frames endpoint (`workers/optimize/app.py`), so the app can use either.

- `src/index.ts`: the Worker (checks the bearer secret and the job, answers 202) and `FramesRunner`, the
  Durable Object that stores each job, runs it in its container from an alarm, and sends the signed callback.
- `container/server.ts`: the server inside the container (Node + Debian ffmpeg).
- `src/plan.ts`: the pure parts, tested from the app's suite (`test/plan.test.ts`, run by `npm test` at the root).

This folder has a Wrangler config (`wrangler.jsonc`), so it is deployed with Wrangler, not `cf`.
Needs the Workers Paid plan, Docker running locally with the buildx plugin (`docker buildx version`), and a
Cloudflare login (`npx wrangler login`).

```bash
cd workers/frames
npm install
npx wrangler deploy                    # builds the image, prints https://nekter-frames.<subdomain>.workers.dev
openssl rand -hex 32                   # the shared secret; keep it for Vercel too
npx wrangler secret put FRAMES_SECRET  # paste it (the Worker reads it; never in a file)
npx wrangler containers list           # the container application and its state
```

Until the secret is set the Worker answers 500 to every job. The first deploy takes a few minutes before
containers answer.

In Vercel (and `.env.local` for the import scripts) set:

- `CF_FRAMES_URL` = the printed workers.dev URL
- `CF_FRAMES_SECRET` = the same secret
- `TAGGING_BROWSER_SHEET=0` (optional) to have website uploads use the container instead of the browser's sheet

Knobs in `wrangler.jsonc` `vars`: `FRAMES_POOL_SIZE` (runners working at once, default 4) and `FRAMES_INSTANCE`
(default `standard-2`: 1 vCPU, 6 GiB). Logs: Workers & Pages > Containers in the dashboard, or
`npx wrangler tail nekter-frames`.

Local checks: `npm run typecheck` here, and `docker build --platform linux/amd64 -t nekter-frames .`.
