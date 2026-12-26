import { withCronAuth } from "@/lib/cron/auth";
import { checkConnections } from "@/lib/connections/check";
import { checkTikTokConnections } from "@/lib/connections/tiktok-account";
import { checkCredentials } from "@/lib/credentials/check";
import { recoverStuckEditorJobs } from "@/lib/editor/jobs";
import { deleteReplacedOriginals, recoverStuckOptimizing } from "@/lib/media/optimize";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = withCronAuth(async () => {
  const results = await checkConnections();
  // TikTok tokens last hours: the ones about to end are renewed.
  const tiktok = await checkTikTokConnections();
  const keys = await checkCredentials();
  // Clips the optimizer never answered for in time: kept as uploaded.
  const clipsRecovered = await recoverStuckOptimizing();
  // Camera originals whose small copy took over more than an hour ago: deleted.
  const originalsDeleted = await deleteReplacedOriginals();
  // Editor jobs with no result in time: failed, with a message in their thread.
  const editorJobsStopped = await recoverStuckEditorJobs();
  return {
    checked: results.length,
    active: results.filter((r) => r.status === "connected").length,
    tiktokChecked: tiktok.checked,
    tiktokExpired: tiktok.expired,
    keysChecked: keys.checked,
    keysFailing: keys.failing,
    clipsRecovered,
    originalsDeleted,
    editorJobsStopped,
  };
});
