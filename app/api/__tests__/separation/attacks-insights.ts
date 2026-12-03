/**
 * Cross-workspace attempts on analytics, ads, admin and reel routes.
 */
import type { RouteAttack, RouteRequest } from "./attacks";
import type { Seeded } from "./world";

const ADMIN_ONLY = "platform admin only";
const LOCAL_REELS = "local reel jobs are platform-admin only until cloud jobs exist";

const byBrand = (victim: Seeded): RouteRequest => ({ query: { brandId: victim.brandId } });
/** A reel job as the local workflow names them; the cut is one a reviewer would act on. */
const cut = { job: "demo", id: "a" };
/** The victim's uploaded cut (seeded by seedReelCut). */
const uploaded = (victim: Seeded): string => {
  if (!victim.reelCutId) throw new Error("seedReelCut was not run for the victim");
  return victim.reelCutId;
};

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
  { route: "app/api/admin/connections/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  { route: "app/api/admin/connections/route.ts", method: "POST", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  { route: "app/api/admin/users/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/admin/users/route.ts",
    method: "PATCH",
    build: (victim) => ({ body: { id: victim.user.userId, action: "disable" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  {
    route: "app/api/admin/users/route.ts",
    method: "PATCH",
    build: (victim) => ({ body: { id: victim.user.userId, action: "delete" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  { route: "app/api/admin/workspaces/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/admin/workspaces/route.ts",
    method: "PATCH",
    build: (victim) => ({ body: { id: victim.workspaceId, status: "disabled" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  {
    route: "app/api/admin/workspaces/route.ts",
    method: "PATCH",
    name: "Claude switches",
    build: (victim) => ({ body: { id: victim.workspaceId, mcpAccess: { organic: "write" } } }),
    skipOwnerControl: ADMIN_ONLY,
  },

  // Claude's connector (Settings > Claude): the switches of the caller's own home workspace only.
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

  { route: "app/api/admin/skill/route.ts", method: "GET", build: () => ({}), skipOwnerControl: ADMIN_ONLY },
  {
    route: "app/api/admin/skill/route.ts",
    method: "POST",
    build: () => ({ body: { action: "save", path: "hooks.md", content: "taken over" } }),
    skipOwnerControl: ADMIN_ONLY,
  },
  { route: "app/api/admin/skill/history/route.ts", method: "GET", build: () => ({ query: { path: "hooks.md" } }), skipOwnerControl: ADMIN_ONLY },

  // Reels (jobs on the machine's disk). With `brand`, any member gets the brand's uploaded cuts (the disk jobs only
  // for the platform admin), so the victim's own request must pass.
  { route: "app/api/reels/route.ts", method: "GET", build: (victim) => ({ query: { brand: victim.slug } }) },
  { route: "app/api/reels/route.ts", method: "GET", name: "every job", build: () => ({}), skipOwnerControl: LOCAL_REELS },
  {
    route: "app/api/reels/route.ts",
    method: "PATCH",
    build: () => ({ body: { ...cut, action: "save_caption", caption: "taken over" } }),
    skipOwnerControl: LOCAL_REELS,
  },
  {
    route: "app/api/reels/accept/route.ts",
    method: "POST",
    build: () => ({ form: { ...cut, voice: "0", hook: "taken over" } }),
    skipOwnerControl: LOCAL_REELS,
  },
  {
    route: "app/api/reels/accept/route.ts",
    method: "POST",
    name: "with a recording",
    build: () => ({ form: { ...cut, voice: "1", hook: "", audio: new Blob(["audio"], { type: "audio/webm" }) } }),
    skipOwnerControl: LOCAL_REELS,
  },
  { route: "app/api/reels/route.ts", method: "DELETE", build: () => ({ body: cut }), skipOwnerControl: LOCAL_REELS },
  { route: "app/api/reels/voice-script/route.ts", method: "POST", build: () => ({ body: cut }), skipOwnerControl: LOCAL_REELS },
  { route: "app/api/reels/voice-ai/route.ts", method: "POST", build: () => ({ body: { ...cut, text: "Hello." } }), skipOwnerControl: LOCAL_REELS },
  { route: "app/api/reels/clips/route.ts", method: "GET", build: () => ({ query: cut }), skipOwnerControl: LOCAL_REELS },
  {
    route: "app/api/reels/clips/route.ts",
    method: "POST",
    build: () => ({ body: { ...cut, clips: [{ file: "IMG_0001.MOV", in: 0, dur: 2, speed: 1 }] } }),
    skipOwnerControl: LOCAL_REELS,
  },
  { route: "app/api/reels/clips/route.ts", method: "POST", name: "revert", build: () => ({ body: { ...cut, revert: true } }), skipOwnerControl: LOCAL_REELS },
  { route: "app/api/reels/media/route.ts", method: "GET", build: () => ({ query: { job: cut.job, file: "previews/a.mp4" } }), skipOwnerControl: LOCAL_REELS },
  {
    route: "app/api/reels/media/route.ts",
    method: "GET",
    name: "source footage",
    build: () => ({ query: { job: cut.job, file: "IMG_0001.MOV", footage: "1" } }),
    skipOwnerControl: LOCAL_REELS,
  },
  {
    route: "app/api/reels/schedule/route.ts",
    method: "POST",
    build: () => ({
      body: { ...cut, caption: "taken over", when: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), mode: "trial-manual", coverAt: 1, hook: "" },
    }),
    skipOwnerControl: LOCAL_REELS,
  },
  { route: "app/api/reels/thumb/route.ts", method: "GET", build: () => ({ query: { job: cut.job, file: "IMG_0001.MOV", t: "0" } }), skipOwnerControl: LOCAL_REELS },

  // Reels uploaded through the connector (reel_cuts rows), named by `ref`: checked against the row's brand.
  { route: "app/api/reels/route.ts", method: "PATCH", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim), action: "save_caption", caption: "taken over" } }) },
  { route: "app/api/reels/route.ts", method: "PATCH", name: "uploaded cut, send back", build: (victim) => ({ body: { ref: uploaded(victim), action: "request_changes", note: "taken over" } }) },
  { route: "app/api/reels/route.ts", method: "DELETE", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim) } }) },
  { route: "app/api/reels/accept/route.ts", method: "POST", name: "uploaded cut", build: (victim) => ({ form: { ref: uploaded(victim), voice: "0", hook: "" } }) },
  {
    route: "app/api/reels/accept/route.ts",
    method: "POST",
    name: "uploaded cut, trimmed",
    build: (victim) => ({ form: { ref: uploaded(victim), voice: "0", hook: "", edits: JSON.stringify([{ from: 1, to: 10 }]) } }),
  },
  { route: "app/api/reels/media/route.ts", method: "GET", name: "uploaded cut", build: (victim) => ({ query: { ref: uploaded(victim), file: "preview" } }) },
  {
    route: "app/api/reels/schedule/route.ts",
    method: "POST",
    name: "uploaded cut",
    build: (victim) => ({
      body: { ref: uploaded(victim), caption: "taken over", when: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), mode: "trial-manual", coverAt: 1, hook: "" },
    }),
  },
  { route: "app/api/reels/schedule/route.ts", method: "DELETE", name: "unschedule an uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim) } }) },
  // Routes an uploaded cut cannot use: still checked against its brand before the plain refusal.
  { route: "app/api/reels/clips/route.ts", method: "GET", name: "uploaded cut", build: (victim) => ({ query: { ref: uploaded(victim) } }) },
  { route: "app/api/reels/clips/route.ts", method: "POST", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim), revert: true } }) },
  { route: "app/api/reels/thumb/route.ts", method: "GET", name: "uploaded cut", build: (victim) => ({ query: { ref: uploaded(victim), file: "a.mov", t: "0" } }) },
  { route: "app/api/reels/voice-ai/route.ts", method: "POST", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim), text: "Hello." } }) },
  { route: "app/api/reels/voice-script/route.ts", method: "POST", name: "uploaded cut", build: (victim) => ({ body: { ref: uploaded(victim) } }) },
];
