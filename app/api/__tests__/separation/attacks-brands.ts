/**
 * Cross-workspace attempts for: brands, people, assets, alerts, the Meta OAuth callback.
 */
import type { RouteAttack } from "./attacks";
import { signUploadToken } from "@/lib/assets/library-upload";
import type { Seeded } from "./world";

const brandQuery = (victim: Seeded) => ({ query: { brandId: victim.brandId } });
const brandParam = (victim: Seeded) => ({ params: { id: victim.brandId } });
const assetParam = (victim: Seeded) => ({ params: { id: victim.assetId } });

const newAsset = (brandId: string) => ({
  brandId,
  blobUrl: "https://files.test/new/upload.jpg",
  kind: "image",
  label: "new upload",
  mimeType: "image/jpeg",
});

const uploadToken = (brandId: string) => ({
  type: "blob.generate-client-token",
  payload: {
    pathname: "upload.mp4",
    callbackUrl: "http://localhost/api/assets/upload-url",
    multipart: false,
    clientPayload: JSON.stringify({ brandId, kind: "video", filename: "upload.mp4", contentType: "video/mp4" }),
  },
});

/** A correctly signed upload token for the victim's brand (the attacker has a session, not the victim's brand). */
const libraryUploadId = (victim: Seeded) =>
  signUploadToken({ a: "33333333-3333-4333-8333-333333333333", b: victim.brandId, w: victim.workspaceId, u: "upload-1", k: "image", f: "a.jpg", c: "image/jpeg", s: 1000, e: null, x: Date.now() + 3_600_000 });

const MIXED = "mixed request: it names the attacker's brand and the victim's record, so neither side owns all of it";

export const routes: RouteAttack[] = [
  // ---- brands ------------------------------------------------------------
  {
    route: "app/api/brands/route.ts",
    method: "GET",
    build: () => ({}),
    attackerMayPass: "names no brand: lists the caller's own brands only",
  },
  {
    route: "app/api/brands/route.ts",
    method: "POST",
    build: () => ({ body: { description: "A new brand made in the caller's own workspace" } }),
    attackerMayPass: "names no brand: creates a brand in the caller's own workspace",
  },
  { route: "app/api/brands/[id]/route.ts", method: "GET", build: brandParam },
  {
    route: "app/api/brands/[id]/route.ts",
    method: "PATCH",
    name: "rename and archive",
    build: (victim) => ({ ...brandParam(victim), body: { name: "Taken over", description: "taken over", status: "archived" } }),
  },
  { route: "app/api/brands/[id]/research/route.ts", method: "GET", build: brandParam },

  // ---- storage (Settings > Storage) ----------------------------------------
  { route: "app/api/brands/[id]/storage/route.ts", method: "GET", build: brandParam },
  { route: "app/api/brands/[id]/text-color/route.ts", method: "GET", build: brandParam },
  { route: "app/api/brands/[id]/text-color/route.ts", method: "PATCH", build: (victim) => ({ ...brandParam(victim), body: { color: null } }) },
  { route: "app/api/brands/[id]/storage/route.ts", method: "PUT", build: (victim) => ({ ...brandParam(victim), body: { retention: "after_post" } }) },

  // ---- app colours (Settings > Persona & Voice) ----------------------------
  { route: "app/api/brands/[id]/app-colors/route.ts", method: "GET", build: brandParam },
  { route: "app/api/brands/[id]/app-colors/route.ts", method: "PATCH", build: (victim) => ({ ...brandParam(victim), body: { status: "kept", accent: "#2f6f4e" } }) },
  // For the victim this answers 409 (no website), so it never fetches anything in tests.
  { route: "app/api/brands/[id]/app-colors/route.ts", method: "POST", build: brandParam },

  // ---- comment replies (Settings > Comment replies) ------------------------
  { route: "app/api/brands/[id]/comment-replies/route.ts", method: "GET", build: brandParam },
  { route: "app/api/brands/[id]/comment-replies/route.ts", method: "PUT", name: "turn on", build: (victim) => ({ ...brandParam(victim), body: { enabled: true, mode: "auto", guidance: "taken over" } }) },
  { route: "app/api/brands/[id]/comment-replies/[replyId]/route.ts", method: "POST", name: "dismiss their reply", build: (victim) => ({ params: { id: victim.brandId, replyId: victim.commentReplyId! }, body: { action: "dismiss" } }) },
  {
    route: "app/api/brands/[id]/comment-replies/[replyId]/route.ts",
    method: "POST",
    name: "own brand, their reply",
    build: (victim, attacker) => ({ params: { id: attacker.brandId, replyId: victim.commentReplyId! }, body: { action: "send", text: "taken over" } }),
    skipOwnerControl: MIXED,
  },

  // ---- chats on or off (Support > Organizations) ------------------------------------
  { route: "app/api/brands/[id]/chats/route.ts", method: "GET", build: brandParam },
  { route: "app/api/brands/[id]/chats/route.ts", method: "PATCH", name: "turn off", build: (victim) => ({ ...brandParam(victim), body: { enabled: false } }), skipOwnerControl: "only Nekter Support may switch Chats; the brand's own people get 403 (lib/auth/__tests__/chats.test.ts)" },

  // ---- editor style (Settings > Editor style) ------------------------------
  { route: "app/api/brands/[id]/editor-style/route.ts", method: "GET", build: brandParam },
  {
    route: "app/api/brands/[id]/editor-style/route.ts",
    method: "POST",
    name: "save a section",
    build: (victim) => ({ ...brandParam(victim), body: { action: "save", section: "opener", value: { picks: { maxWords: 4 }, notes: "taken over" } } }),
  },
  { route: "app/api/brands/[id]/editor-style/route.ts", method: "POST", name: "reset a section", build: (victim) => ({ ...brandParam(victim), body: { action: "reset", section: "never" } }) },
  { route: "app/api/brands/[id]/editor-style/history/route.ts", method: "GET", build: (victim) => ({ ...brandParam(victim), query: { section: "never" } }) },

  // ---- the brand's default text colour (Settings > Editor style) -----------
  { route: "app/api/brands/[id]/text-color/route.ts", method: "GET", build: brandParam },
  { route: "app/api/brands/[id]/text-color/route.ts", method: "PATCH", name: "change the colour", build: (victim) => ({ ...brandParam(victim), body: { color: "white" } }) },
  {
    route: "app/api/brands/[id]/editor-style/suggestions/route.ts",
    method: "POST",
    name: "accept their suggestion",
    build: (victim) => ({ ...brandParam(victim), body: { suggestionId: victim.styleSuggestionId, decision: "accept" } }),
  },
  {
    route: "app/api/brands/[id]/editor-style/suggestions/route.ts",
    method: "POST",
    name: "own brand, their suggestion",
    build: (victim, attacker) => ({ params: { id: attacker.brandId }, body: { suggestionId: victim.styleSuggestionId, decision: "dismiss" } }),
    skipOwnerControl: MIXED,
  },

  // ---- music library (Settings > Music) ------------------------------------
  { route: "app/api/brands/[id]/music/route.ts", method: "GET", build: brandParam },
  { route: "app/api/brands/[id]/music/route.ts", method: "PATCH", name: "turn off their track", build: (victim) => ({ ...brandParam(victim), body: { id: victim.musicTrackId, active: false } }) },
  {
    route: "app/api/brands/[id]/music/route.ts",
    method: "PATCH",
    name: "own brand, their track",
    build: (victim, attacker) => ({ params: { id: attacker.brandId }, body: { id: victim.musicTrackId, active: false } }),
    skipOwnerControl: MIXED,
  },
  // For the victim this answers 503 in tests (no storage configured): past the brand check, nothing written.
  { route: "app/api/brands/[id]/music/route.ts", method: "POST", name: "start an upload", build: (victim) => ({ ...brandParam(victim), body: { action: "start", filename: "song.mp3", size: 1000 } }) },
  // For the victim this answers 409 (no "About" answers yet), so it never starts a run in tests.
  { route: "app/api/brands/[id]/research/route.ts", method: "POST", build: (victim) => ({ ...brandParam(victim), body: { restart: true } }) },

  // ---- assets ------------------------------------------------------------
  { route: "app/api/assets/route.ts", method: "GET", build: brandQuery },
  {
    route: "app/api/assets/route.ts",
    method: "GET",
    name: "with filters",
    build: (victim) => ({ query: { brandId: victim.brandId, archived: "all", kind: "video", pending: "false" } }),
  },
  { route: "app/api/assets/route.ts", method: "POST", build: (victim) => ({ body: newAsset(victim.brandId) }) },
  {
    route: "app/api/assets/route.ts",
    method: "POST",
    name: "attached to their draft",
    build: (victim) => ({ body: { ...newAsset(victim.brandId), draftId: victim.draftId, slotIndex: 1, role: "primary" } }),
  },
  {
    route: "app/api/assets/route.ts",
    method: "POST",
    name: "own brand, their draft",
    build: (victim, attacker) => ({ body: { ...newAsset(attacker.brandId), draftId: victim.draftId, slotIndex: 1, role: "primary" } }),
    skipOwnerControl: MIXED,
  },
  { route: "app/api/assets/[id]/route.ts", method: "GET", build: assetParam },
  { route: "app/api/assets/[id]/download/route.ts", method: "GET", build: assetParam, skipOwnerControl: "the seeded asset is an outside link, not a stored file, so its owner gets 404 too" },
  {
    route: "app/api/assets/[id]/route.ts",
    method: "PATCH",
    build: (victim) => ({ ...assetParam(victim), body: { label: "taken over", tags: ["x"], archived: true, notes: "taken over" } }),
  },
  { route: "app/api/assets/[id]/route.ts", method: "DELETE", build: assetParam },
  { route: "app/api/assets/[id]/preview/route.ts", method: "GET", build: assetParam },
  {
    route: "app/api/assets/[id]/route.ts",
    method: "PATCH",
    name: "star and move to an event",
    build: (victim) => ({ ...assetParam(victim), body: { picked: true, eventName: "Taken over", eventMonth: "2026-06" } }),
  },
  { route: "app/api/assets/events/route.ts", method: "GET", build: brandQuery },
  { route: "app/api/assets/[id]/retag/route.ts", method: "POST", build: assetParam },
  { route: "app/api/assets/tag-vocabulary/route.ts", method: "GET", build: brandQuery },
  { route: "app/api/assets/events/clean-name/route.ts", method: "POST", build: (victim) => ({ body: { brandId: victim.brandId, name: "sun bum x aloha" } }), skipOwnerControl: "the owner's own call would ask Claude (no test calls it); the cleaner, its fallback and its prompt are covered in lib/assets/__tests__/batch-form.test.ts" },
  { route: "app/api/assets/uploads/report/route.ts", method: "POST", build: (victim) => ({ body: { brandId: victim.brandId, files: [{ name: "a.mov", size: 1000, stage: "upload", message: "The connection dropped." }] } }) },
  { route: "app/api/assets/purge/route.ts", method: "POST", build: (victim) => ({ body: { brandId: victim.brandId, assetIds: [victim.assetId], confirm: true } }), skipOwnerControl: "the owner's own call would delete from storage; purging, the brand check and the limits are covered in app/api/assets/purge/__tests__/route.test.ts and lib/assets/__tests__/purge.test.ts" },
  { route: "app/api/assets/retag/route.ts", method: "POST", build: (victim) => ({ body: { brandId: victim.brandId, assetIds: [victim.assetId] } }) },
  {
    route: "app/api/assets/retag/route.ts",
    method: "POST",
    name: "own brand, their asset",
    build: (victim, attacker) => ({ body: { brandId: attacker.brandId, assetIds: [victim.assetId] } }),
    attackerMayPass: "names the attacker's own brand; the victim's asset is not in it, so nothing is queued (queued: 0)",
    skipOwnerControl: MIXED,
  },

  // ---- library uploads (R2; with storage off the victim's own call stops at 503, which is not a refusal) ----
  { route: "app/api/assets/uploads/check/route.ts", method: "POST", build: (victim) => ({ body: { brandId: victim.brandId, md5s: ["d41d8cd98f00b204e9800998ecf8427e"] } }) },
  { route: "app/api/assets/uploads/route.ts", method: "POST", build: (victim) => ({ body: { brandId: victim.brandId, filename: "a.jpg", size: 1000, eventName: "Taken over" } }) },
  { route: "app/api/assets/uploads/[mediaId]/parts/route.ts", method: "POST", build: (victim) => ({ params: { mediaId: libraryUploadId(victim) }, body: { partNumbers: [1] } }) },
  { route: "app/api/assets/uploads/[mediaId]/complete/route.ts", method: "POST", build: (victim) => ({ params: { mediaId: libraryUploadId(victim) }, body: { parts: [{ partNumber: 1, etag: "e1" }] } }) },
  { route: "app/api/assets/uploads/[mediaId]/abort/route.ts", method: "POST", build: (victim) => ({ params: { mediaId: libraryUploadId(victim) } }) },
  {
    route: "app/api/assets/events/[id]/route.ts",
    method: "PATCH",
    name: "rename and set rights",
    build: (victim) => ({ params: { id: victim.assetEventId }, body: { name: "Taken over", usageRights: "public", client: "taken over", month: "2026-06" } }),
  },
  {
    route: "app/api/assets/events/[id]/route.ts",
    method: "DELETE",
    name: "delete their event",
    build: (victim) => ({ params: { id: victim.assetEventId }, query: { brandId: victim.brandId } }),
  },
  {
    route: "app/api/assets/events/[id]/route.ts",
    method: "DELETE",
    name: "own brand, their event",
    build: (victim, attacker) => ({ params: { id: victim.assetEventId }, query: { brandId: attacker.brandId } }),
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/assets/upload-url/route.ts",
    method: "POST",
    name: "upload token for their brand",
    build: (victim) => ({ body: uploadToken(victim.brandId) }),
  },

  // ---- people (Settings > People): the caller's own workspace only ----------
  {
    route: "app/api/workspace/members/route.ts",
    method: "GET",
    build: () => ({}),
    attackerMayPass: "names no workspace: lists the caller's own workspace's people and brands only",
  },
  // For the victim this stops at 503 (Supabase can't be asked in tests): past the owner and brand checks, nothing written.
  { route: "app/api/workspace/members/route.ts", method: "POST", name: "add someone to their brand", build: (victim) => ({ body: { email: "new.person@example.test", role: "editor", brandIds: [victim.brandId] } }) },
  // Someone else's invitation: cancelling or resending it answers 404 for the attacker and leaves the row alone.
  { route: "app/api/workspace/members/invites/[id]/route.ts", method: "DELETE", name: "cancel their invitation", build: (victim) => ({ params: { id: victim.inviteId! } }) },
  { route: "app/api/workspace/members/invites/[id]/resend/route.ts", method: "POST", name: "resend their invitation", build: (victim) => ({ params: { id: victim.inviteId! } }) },
  // For the victim, restricting themself (the owner) answers 400; null (every brand) is a valid no-op.
  { route: "app/api/workspace/members/[userId]/route.ts", method: "PATCH", name: "their owner's brands", build: (victim) => ({ params: { userId: victim.user.userId }, body: { brandIds: null } }) },
  {
    route: "app/api/workspace/members/[userId]/route.ts",
    method: "PATCH",
    name: "restrict their owner to their brand",
    build: (victim) => ({ params: { userId: victim.user.userId }, body: { brandIds: [victim.brandId] } }),
  },
  // For the victim this answers 409 (the last owner stays), so nobody is removed.
  { route: "app/api/workspace/members/[userId]/route.ts", method: "DELETE", name: "remove their owner", build: (victim) => ({ params: { userId: victim.user.userId } }) },

  // ---- alerts ------------------------------------------------------------
  { route: "app/api/alerts/route.ts", method: "GET", name: "their brand", build: brandQuery },
  {
    route: "app/api/alerts/route.ts",
    method: "GET",
    name: "no brand",
    build: () => ({}),
    attackerMayPass: "names no brand: lists alerts for the caller's own brands only",
  },
  {
    route: "app/api/alerts/route.ts",
    method: "GET",
    name: "scope=all with their brand",
    build: (victim) => ({ query: { scope: "all", brandId: victim.brandId } }),
    attackerMayPass: "scope=all ignores the brand id and lists alerts for the caller's own brands only",
  },

  // ---- Meta OAuth callback -----------------------------------------------
  {
    route: "app/api/oauth/meta/callback/route.ts",
    method: "GET",
    name: "state names their brand",
    build: (victim) => ({ query: { code: "meta-code", state: `${victim.brandId}|nonce` } }),
  },
  {
    route: "app/api/oauth/meta/callback/route.ts",
    method: "GET",
    name: "with page and ad account picks",
    build: (victim) => ({ query: { code: "meta-code", state: `${victim.brandId}|nonce`, page_id: "1", ad_account_id: "act_1" } }),
  },

  // ---- TikTok ------------------------------------------------------------
  {
    route: "app/api/oauth/tiktok/start/route.ts",
    method: "GET",
    build: (victim) => ({ query: { brandId: victim.brandId } }),
  },
  {
    route: "app/api/oauth/tiktok/callback/route.ts",
    method: "GET",
    name: "state names their brand",
    build: (victim) => ({ query: { code: "tiktok-code", state: `${victim.brandId}|nonce` } }),
  },
  {
    route: "app/api/tiktok/account/route.ts",
    method: "GET",
    build: (victim) => ({ query: { brandId: victim.brandId } }),
  },
  {
    route: "app/api/tiktok/account/route.ts",
    method: "DELETE",
    build: (victim) => ({ query: { brandId: victim.brandId } }),
  },
  {
    route: "app/api/tiktok/creator/route.ts",
    method: "GET",
    build: (victim) => ({ query: { brandId: victim.brandId } }),
  },
];
