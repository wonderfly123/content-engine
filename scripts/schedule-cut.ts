/**
 * Put a finished, approved video on the posting calendar as an Instagram Reel.
 * Scheduling IS the approval: the publish cron posts it at the scheduled time.
 *
 * Usage:
 *   npx tsx scripts/schedule-cut.ts <brand-slug> <video.mp4> <caption | caption.txt> "<when>" <cover-seconds> [trial-manual|trial-auto|normal|reels-only|story] ["<title>"] [--job <job> --cut <cut id>] [--env <file>]
 *   <cover-seconds> is the frame the user confirmed as the cover (thumbnail), in seconds into the video (not used for a Story: pass 0).
 *   normal = Reels and grid; reels-only = Reels tab only (not on the grid); story = a Story (no caption or cover; 3 to 60 seconds).
 *   <when> is anything Date can parse in local time, e.g. "2026-11-12 09:00".
 *   --job/--cut name the review cut this is: its finished video is filed once with its source clips, and the cut's
 *   row in review moves to `scheduled` with the post's id and time (no hand edit of review.json needed).
 *   Without --job/--cut a cut is created in the app (job "direct-schedule"), already `scheduled` and linked to the
 *   post, with a copy of the video on R2, so Plan, Calendar and the board show and open it like any other. It has no
 *   clip list. If that fails after the post was made, the post stays scheduled, the script says how to link it, and
 *   it exits non-zero.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { startCli } from "./lib/cli-env";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  startCli(argv);
  const { scheduleCut, REEL_MODES } = await import("@/lib/reels/schedule");
  const { recordScheduled, rowByName } = await import("@/lib/reels/schedule-row");
  const flag = (name: string): string | undefined => { const i = argv.indexOf(name); return i < 0 ? undefined : argv.splice(i, 2)[1]; };
  const job = flag("--job");
  const cutId = flag("--cut");
  const [slug, videoArg, captionArg, whenArg, coverArg, modeArg = "trial-manual", title] = argv;
  const mode = REEL_MODES.find((m) => m === modeArg);
  const coverAt = Number(coverArg);
  if (!slug || !videoArg || !captionArg || !whenArg || !mode || !coverArg || !Number.isFinite(coverAt) || Boolean(job) !== Boolean(cutId)) {
    console.error('Usage: schedule-cut.ts <brand-slug> <video.mp4> <caption | caption.txt> "<when>" <cover-seconds> [trial-manual|trial-auto|normal|reels-only|story] ["<title>"] [--job <job> --cut <cut id>] [--env <file>]');
    process.exit(1);
  }
  const caption = existsSync(captionArg) ? readFileSync(captionArg, "utf8") : captionArg;
  // The cut in review, found before anything is posted so a wrong name stops here.
  const found = job && cutId ? await rowByName(slug, job, cutId) : null;
  if (job && cutId && !found) throw new Error(`no cut ${job}/${cutId} in review for brand "${slug}"; run reel:sync push first if it is new`);
  // Collaborators the reviewer chose in Final review travel with the cut (an approval that waited for new opening text keeps them too).
  const collaborators = found?.row.cut.approval?.collaborators ?? found?.row.cut.collaborators;
  // The people tagged in Final review travel the same way.
  const userTags = found?.row.cut.approval?.userTags ?? found?.row.cut.userTags;
  // No review cut named: one is made after the post. Whatever it needs is checked now, before anything is posted.
  let owner = null;
  if (!found) {
    const { ownerScopeBySlug } = await import("@/lib/reels/local-rows");
    const { requireStorageRoom } = await import("@/lib/reels/direct-cut-row");
    const { r2Config } = await import("@/lib/storage/r2");
    r2Config();
    owner = await ownerScopeBySlug(slug);
    if (existsSync(resolve(videoArg))) await requireStorageRoom(owner.workspaceId, statSync(resolve(videoArg)).size);
  }
  const done = await scheduleCut({
    brandSlug: slug, workspaceId: found?.scope.workspaceId ?? owner?.workspaceId, video: resolve(videoArg), caption, when: new Date(whenArg), mode, coverAt, title, job, cutId, edl: found?.row.cut.local?.edl, collaborators, userTags,
    // A library photo the reviewer chose as the cover travels with the cut too.
    coverAssetId: found?.row.cut.coverAssetId,
  });
  console.log(`scheduled "${done.title}" for ${done.when.toLocaleString()} on ${done.brandName} Instagram (${mode})`);
  console.log(`post ${done.postId}`);
  if (found) {
    await recordScheduled(found.scope, found.row.id, { postId: done.postId, when: done.when, caption, coverAt, mode, collaborators, userTags });
    console.log(`cut ${job}/${cutId} is now scheduled in review (run reel:sync pull to refresh review.json)`);
  }
  if (owner) {
    const { createDirectCut } = await import("@/lib/reels/direct-cut-row");
    const { DIRECT_JOB, linkFailureMessage } = await import("@/lib/reels/direct-cut");
    try {
      const linked = await createDirectCut(
        owner,
        { title: done.title, seconds: done.seconds, postId: done.postId, when: done.when, caption: mode === "story" ? "" : caption, mode, coverAt },
        { kind: "file", path: resolve(videoArg) },
      );
      console.log(`cut ${DIRECT_JOB}/${linked.cutId} is in the app, linked to the post`);
    } catch (err) {
      console.error(linkFailureMessage(done.postId, slug, (err as Error).message));
      process.exitCode = 1;
    }
  }
  // The finished video is tagged by the AI after the post is made: wait for it so the process does not stop first.
  if (done.tagging) await done.tagging.catch(() => undefined);
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((err) => { console.error((err as Error).message); process.exit(1); });
