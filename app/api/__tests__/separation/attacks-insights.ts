/**
 * Cross-workspace attempts on analytics, ads, admin and reel routes.
 */
import type { RouteAttack, RouteRequest } from "./attacks";
import type { Seeded } from "./world";

const ADMIN_ONLY = "platform admin only";
const NO_REF = "every reels request names a cut by its row id (ref); without one it is refused for everyone, the owner included";

const byBrand = (victim: Seeded): RouteRequest => ({ query: { brandId: victim.brandId } });
/** A cut named the old way (job folder and cut id), which no route accepts any more. */
const diskCut = { job: "demo", id: "a" };
/** The victim's uploaded cut (seeded by seedReelCut). */
const uploaded = (victim: Seeded): string => {
  if (!victim.reelCutId) throw new Error("seedReelCut was not run for the victim");
  return victim.reelCutId;
};

/** The victim's cut uploaded with its library clip list, and the library video it uses (seeded by seedCloudReelCut). */
const cloud = (victim: Seeded): { cut: string; asset: string } => {
  if (!victim.cloudCutId || !victim.cloudAssetId) throw new Error("seedCloudReelCut was not run for the victim");
  return { cut: victim.cloudCutId, asset: victim.cloudAssetId };
};
const cloudShots = (asset: string) => [{ file: asset, in: 1, dur: 3, speed: 1 }, { file: asset, in: 5, dur: 3, speed: 1, sound: true }];
const OWN_CUT_THEIR_ASSET = "the attacker's own cut naming the victim's library video: answered like an asset that does not exist (400 or 404), with nothing of the victim's in it";

export const routes: RouteAttack[] = [
  // Analytics
  { route: "app/api/analytics/post/[id]/route.ts", method: "GET", build: (victim) => ({ params: { id: victim.postId } }) },
  { route: "app/api/analytics/posts/route.ts", method: "GET", build: byBrand },
  { route: "app/api/analytics/posts/route.ts", method: "GET", name: "all time", build: (victim) => ({ query: { brandId: victim.brandId, range: "all" } }) },
  { route: "app/api/analytics/topline/route.ts", method: "GET", build: byBrand },
  { route: "app/api/analytics/topline/route.ts", method: "GET", name: "all time", build: (victim) => ({ query: { brandId: victim.brandId, range: "all" } }) },
  { route: "app/api/analytics/trends/route.ts", method: "GET", build: byBrand },
  {
    route: "app/api/analytics/refresh/route.ts",
    method: "POST",
    build: (victim) => ({ body: { brandId: victim.brandId } }),
  },

  // Ads
  { route: "app/api/ads/campaigns/route.ts", method: "GET", build: byBrand },
  { route: "app/api/ads/summary/route.ts", method: "GET", build: (victim) => ({ query: { brandId: victim.brandId, days: "90" } }) },

  // Admin
  { route: "app/api/support/connections/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  { route: "app/api/support/users/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/support/users/route.ts",
    method: "PATCH",
    build: (victim) => ({ body: { id: victim.user.userId, action: "disable" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  {
    route: "app/api/support/users/route.ts",
    method: "PATCH",
    build: (victim) => ({ body: { id: victim.user.userId, action: "delete" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  { route: "app/api/support/workspaces/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/support/workspaces/route.ts",
    method: "PATCH",
    build: (victim) => ({ body: { id: victim.workspaceId, status: "disabled" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  {
    route: "app/api/support/workspaces/route.ts",
    method: "PATCH",
    name: "Claude switches",
    build: (victim) => ({ body: { id: victim.workspaceId, mcpAccess: { organic: "write" } } }),
    skipOwnerControl: ADMIN_ONLY,
  },

  // Claude's connector (Claude Code page): the switches of the caller's own home workspace only.
  { route: "app/api/workspace/mcp-access/route.ts", method: "GET", build: () => ({}), attackerMayPass: "names no workspace: reads the caller's own workspace's switches only" },
  {
    route: "app/api/workspace/mcp-access/route.ts",
    method: "PUT",
    build: () => ({ body: { organic: "write" } }),
    attackerMayPass: "names no workspace: changes the caller's own workspace's switches only",
  },
  ...(["GET", "POST", "DELETE"] as const).map((method) => ({
    route: "app/api/mcp/route.ts",
    method,
    name: "without an OAuth bearer token",
    build: () => ({}),
    skipOwnerControl: "Claude's OAuth token is the only way in (a session alone is refused); its tools use the same require* checks, tested in lib/mcp/__tests__/registry.test.ts",
  })),

  {
    route: "app/api/mcp/skill/route.ts",
    method: "GET",
    name: "without a skill download token",
    build: () => ({}),
    skipOwnerControl: "A signed 15 minute token from get_editor_setup is the only way in (a session alone is refused with 403); the archive is platform-wide skill text and scripts, never workspace data. Token checks: lib/mcp/__tests__/skill-token.test.ts",
  },

  { route: "app/api/support/skill/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/support/skill/route.ts",
    method: "POST",
    build: () => ({ body: { action: "save", path: "hooks.md", content: "taken over" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  { route: "app/api/support/errors/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/support/errors/route.ts",
    method: "PATCH",
    build: () => ({ body: { id: "00000000-0000-4000-8000-000000000001", resolved: true } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  // View as an organization: Nekter Support only (requireSupport). Each is refused for an organization admin; the
  // view itself (what Support may then reach) is tested in app/api/__tests__/support-view.test.ts.
  { route: "app/api/support/view/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  { route: "app/api/support/view/route.ts", method: "POST", build: (victim) => ({ body: { workspaceId: victim.workspaceId } }), skipOwnerControl: ADMIN_ONLY },
  { route: "app/api/support/view/route.ts", method: "DELETE", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  { route: "app/api/support/views/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  { route: "app/api/support/platform-usage/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  // Spend (Nekter Support only): the figures per organization and per service, and typing in a service's cost.
  { route: "app/api/support/spend/route.ts", method: "GET", build: () => ({ query: { month: "2026-12" } }), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/support/spend/route.ts",
    method: "PUT",
    build: () => ({ body: { month: "2026-12", service: "Vercel", amountUsd: 20, note: "taken over" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  // Access requests (Nekter Support only): the list of people asking for an account, and approving one.
  { route: "app/api/support/access-requests/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/support/access-requests/route.ts",
    method: "PATCH",
    build: () => ({ body: { id: "00000000-0000-4000-8000-000000000001", action: "approve" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  { route: "app/api/support/skill/history/route.ts", method: "GET", build: () => ({ query: { path: "hooks.md" } }), skipOwnerControl: ADMIN_ONLY },

  // Reels: every cut is a reel_cuts row named by `ref` and checked against the row's brand. With `brand`, any member
  // gets the brand's cuts, so the victim's own request must pass.
  { route: "app/api/reels/route.ts", method: "GET", build: (victim) => ({ query: { brand: victim.slug } }) },
  { route: "app/api/reels/route.ts", method: "GET", name: "without a brand", build: () => ({}), skipOwnerControl: NO_REF },
  // The old job+id form is gone: refused for everyone.
  { route: "app/api/reels/route.ts", method: "PATCH", name: "job and id, no ref", build: () => ({ body: { ...diskCut, action: "save_caption", caption: "taken over" } }), skipOwnerControl: NO_REF },
  { route: "app/api/reels/clips/route.ts", method: "GET", name: "job and id, no ref", build: () => ({ query: diskCut }), skipOwnerControl: NO_REF },
  { route: "app/api/reels/media/route.ts", method: "GET", name: "job and file, no ref", build: () => ({ query: { job: diskCut.job, file: "previews/a.mp4" } }), skipOwnerControl: NO_REF },
  // Local-file actions named by ref: checked against the row's brand first; the victim (not platform admin, no files
  // on this server) then gets the plain refusal, never the files.
  { route: "app/api/reels/accept/route.ts", method: "POST", name: "uploaded cut, opening text", build: (victim) => ({ form: { ref: uploaded(victim), voice: "0", hook: "taken over" } }) },
  {
    route: "app/api/reels/accept/route.ts",
    method: "POST",
    name: "uploaded cut, with a recording",
    build: (victim) => ({ form: { ref: uploaded(victim), voice: "1", hook: "", audio: new Blob(["audio"], { type: "audio/webm" }) } }),
  },
  { route: "app/api/reels/clips/route.ts", method: "POST", name: "uploaded cut, save clips", build: (victim) => ({ body: { ref: uploaded(victim), clips: [{ file: "IMG_0001.MOV", in: 0, dur: 2, speed: 1 }] } }) },
  { route: "app/api/reels/media/route.ts", method: "GET", name: "uploaded cut, source footage", build: (victim) => ({ query: { ref: uploaded(victim), footage: "1", file: "IMG_0001.MOV" } }), skipOwnerControl: "source footage is served only where the cut's local files are, to the platform admin: 404 for everyone else" },
  { route: "app/api/reels/route.ts", method: "PATCH", name: "uploaded cut, voice script", build: (victim) => ({ body: { ref: uploaded(victim), action: "save_voice_script", voiceScript: "taken over" } }) },

  // Reels uploaded through the connector (reel_cuts rows), named by `ref`: checked against the row's brand.
  { route: "app/api/reels/route.ts", method: "PATCH", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim), action: "save_caption", caption: "taken over" } }) },
  { route: "app/api/reels/route.ts", method: "PATCH", name: "uploaded cut, send back", build: (victim) => ({ body: { ref: uploaded(victim), action: "request_changes", note: "taken over" } }) },
  { route: "app/api/reels/route.ts", method: "DELETE", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim) } }) },
  { route: "app/api/reels/slides/route.ts", method: "POST", name: "uploaded cut, reorder pictures", build: (victim) => ({ body: { ref: uploaded(victim), order: ["slide-02.jpg", "slide-01.jpg"] } }) },
  { route: "app/api/reels/slide-text/route.ts", method: "POST", name: "uploaded cut, slide text", build: (victim) => ({ body: { ref: uploaded(victim), file: "slide-01.jpg", block: null } }) },
  { route: "app/api/reels/slide-frame/route.ts", method: "POST", name: "uploaded cut, slide frame", build: (victim) => ({ body: { ref: uploaded(victim), file: "slide-01.jpg", frame: null } }) },
  { route: "app/api/reels/slide-pictures/upload/route.ts", method: "POST", name: "uploaded cut, picture upload link", build: (victim) => ({ body: { ref: uploaded(victim), contentType: "image/jpeg", sizeBytes: 1000 } }) },
  { route: "app/api/reels/slide-pictures/route.ts", method: "POST", name: "uploaded cut, remove a picture", build: (victim) => ({ body: { ref: uploaded(victim), action: "remove", file: "slide-01.jpg" } }) },
  {
    route: "app/api/reels/slide-pictures/route.ts",
    method: "POST",
    name: "uploaded cut, add a library picture",
    build: (victim) => ({ body: { ref: uploaded(victim), action: "add", source: { asset: "00000000-0000-4000-8000-0000000000ff" }, focus: { x: 0.5, y: 0.5 } } }),
  },
  { route: "app/api/reels/accept/route.ts", method: "POST", name: "uploaded cut", build: (victim) => ({ form: { ref: uploaded(victim), voice: "0", hook: "" } }) },
  {
    route: "app/api/reels/accept/route.ts",
    method: "POST",
    name: "uploaded cut, trimmed",
    build: (victim) => ({ form: { ref: uploaded(victim), voice: "0", hook: "", edits: JSON.stringify([{ from: 1, to: 10 }]) } }),
  },
  { route: "app/api/reels/media/route.ts", method: "GET", name: "uploaded cut", build: (victim) => ({ query: { ref: uploaded(victim), file: "preview" } }) },
  { route: "app/api/reels/collab/suggestions/route.ts", method: "GET", name: "uploaded cut, collab suggestions", build: (victim) => ({ query: { ref: uploaded(victim) } }) },
  { route: "app/api/reels/collab/accounts/route.ts", method: "GET", name: "uploaded cut, saved accounts", build: (victim) => ({ query: { ref: uploaded(victim), q: "a" } }) },
  { route: "app/api/reels/collab/lookup/route.ts", method: "POST", name: "uploaded cut, account lookup", build: (victim) => ({ body: { ref: uploaded(victim), handle: "someone" } }) },
  {
    route: "app/api/reels/schedule/route.ts",
    method: "POST",
    name: "uploaded cut",
    build: (victim) => ({
      body: { ref: uploaded(victim), caption: "taken over", when: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), mode: "trial-manual", coverAt: 1, hook: "" },
    }),
  },
  {
    route: "app/api/reels/schedule/route.ts",
    method: "POST",
    name: "uploaded cut, as a Story (no caption or cover)",
    build: (victim) => ({ body: { ref: uploaded(victim), caption: "", when: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), mode: "story" } }),
  },
  {
    route: "app/api/reels/schedule/route.ts",
    method: "POST",
    name: "uploaded cut, Reels tab only",
    build: (victim) => ({ body: { ref: uploaded(victim), caption: "taken over", when: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), mode: "reels-only", coverAt: 1, hook: "" } }),
  },
  { route: "app/api/reels/schedule/route.ts", method: "PATCH", name: "change a scheduled uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim), caption: "taken over" } }) },
  { route: "app/api/reels/schedule/route.ts", method: "DELETE", name: "unschedule an uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim) } }) },
  // Routes an uploaded cut cannot use: still checked against its brand before the plain refusal.
  { route: "app/api/reels/clips/route.ts", method: "GET", name: "uploaded cut", build: (victim) => ({ query: { ref: uploaded(victim) } }) },
  { route: "app/api/reels/clips/route.ts", method: "POST", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim), revert: true } }) },
  { route: "app/api/reels/thumb/route.ts", method: "GET", name: "uploaded cut", build: (victim) => ({ query: { ref: uploaded(victim), file: "a.mov", t: "0" } }) },
  { route: "app/api/reels/voice-ai/route.ts", method: "POST", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim), text: "Hello." } }) },
  { route: "app/api/reels/voice-script/route.ts", method: "POST", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim) } }) },

  // Cuts uploaded with their shots by library asset (cloud clips): Edit clips for any member who reaches the brand.
  { route: "app/api/reels/clips/route.ts", method: "GET", name: "cloud clips", build: (victim) => ({ query: { ref: cloud(victim).cut } }) },
  // The victim's own save is answered "cloud rendering is not set up" here (no render container in tests).
  { route: "app/api/reels/clips/route.ts", method: "POST", name: "cloud clips, save an edit", build: (victim) => ({ body: { ref: cloud(victim).cut, clips: cloudShots(cloud(victim).asset) } }) },
  { route: "app/api/reels/clips/route.ts", method: "POST", name: "cloud clips, back to the original", build: (victim) => ({ body: { ref: cloud(victim).cut, revert: true } }) },
  {
    route: "app/api/reels/clips/route.ts",
    method: "POST",
    name: "cloud clips, own cut naming their library video",
    build: (victim, attacker) => ({ body: { ref: cloud(attacker).cut, clips: cloudShots(cloud(victim).asset) } }),
    attackerMayPass: OWN_CUT_THEIR_ASSET,
    skipOwnerControl: "the request names the attacker's cut",
  },
  {
    route: "app/api/reels/route.ts",
    method: "PATCH",
    name: "cloud clips, notes pinned to clips",
    build: (victim) => ({ body: { ref: cloud(victim).cut, action: "request_changes", clipNotes: [{ clip: 1, from: 0, to: 3, text: "taken over" }] } }),
  },
  // Voice-over and opening text on the live site: the recording's link and the accept that renders it, checked against the row's brand.
  { route: "app/api/reels/voice/route.ts", method: "POST", name: "cloud clips, a link for a recording", build: (victim) => ({ body: { ref: cloud(victim).cut, contentType: "audio/webm;codecs=opus", sizeBytes: 1000 } }) },
  { route: "app/api/reels/voice/route.ts", method: "POST", name: "uploaded cut, a link for a recording", build: (victim) => ({ body: { ref: uploaded(victim), contentType: "audio/webm", sizeBytes: 1000 } }) },
  { route: "app/api/reels/accept/route.ts", method: "POST", name: "cloud clips, voice-over and opening text", build: (victim) => ({ form: { ref: cloud(victim).cut, voice: "1", hook: "taken over" } }) },
  { route: "app/api/reels/accept/route.ts", method: "POST", name: "cloud clips, opening text", build: (victim) => ({ form: { ref: cloud(victim).cut, voice: "0", hook: "taken over" } }) },
  // Download with the reviewer's choices (a side render) and its ready file, checked against the row's brand.
  { route: "app/api/reels/download/route.ts", method: "POST", name: "cloud clips, a download with opening text", build: (victim) => ({ body: { ref: cloud(victim).cut, voice: false, hook: "taken over", placement: null, style: null, start: true } }) },
  { route: "app/api/reels/download/route.ts", method: "GET", name: "cloud clips, a ready download", build: (victim) => ({ query: { ref: cloud(victim).cut, fp: "0".repeat(32) } }), skipOwnerControl: "no download is ready in the seeded world, so the owner gets 404 too" },
  { route: "app/api/reels/media/route.ts", method: "GET", name: "cloud clips, web copy of a shot", build: (victim) => ({ query: { ref: cloud(victim).cut, footage: "1", file: cloud(victim).asset } }) },
  {
    route: "app/api/reels/media/route.ts",
    method: "GET",
    name: "cloud clips, own cut naming their library video",
    build: (victim, attacker) => ({ query: { ref: cloud(attacker).cut, footage: "1", file: cloud(victim).asset } }),
    skipOwnerControl: "the request names the attacker's cut",
  },
  { route: "app/api/reels/media/route.ts", method: "GET", name: "cloud clips, sound of the live preview", build: (victim) => ({ query: { ref: cloud(victim).cut, file: "audio" } }) },
  { route: "app/api/reels/media/route.ts", method: "GET", name: "cloud clips, voice-over of the live preview", build: (victim) => ({ query: { ref: cloud(victim).cut, file: "voice" } }), skipOwnerControl: "the seeded cut has no voice-over: 404 for everyone" },
  { route: "app/api/reels/thumb/route.ts", method: "GET", name: "cloud clips, a shot's thumbnail", build: (victim) => ({ query: { ref: cloud(victim).cut, file: cloud(victim).asset } }) },
  {
    route: "app/api/reels/thumb/route.ts",
    method: "GET",
    name: "cloud clips, own cut naming their library video",
    build: (victim, attacker) => ({ query: { ref: cloud(attacker).cut, file: cloud(victim).asset } }),
    skipOwnerControl: "the request names the attacker's cut",
  },
  {
    route: "app/api/media/render/route.ts",
    method: "POST",
    name: "unsigned render callback swapping their cut's video",
    // No session can open this route: without the render container's HMAC signature it is refused for everyone.
    build: () => ({ body: { jobId: "00000000-0000-4000-8000-0000000000ae", kind: "render", ok: true, seconds: 6, sizeBytes: 1, width: 1080, height: 1920, computeSeconds: 1 } }),
    skipOwnerControl: "the render container signs every callback; a signed-in user is not a way in (signed callbacks are tested in app/api/reels/__tests__/cloud-routes.test.ts)",
  },
];
