/**
 * Cross-workspace attempts that mix ids: the caller's own brand, thread or member together with an id
 * of the other organization (a list holding one of each, a record of theirs under a brand of ours).
 * The other files attack with the victim's ids alone; these prove that a route which checks the
 * brand or thread and then trusts an id from the body or query does not trust the wrong one.
 *
 * An attack marked attackerMayPass is one the route answers with a plain 400 / 409 or an empty result
 * rather than 404 (the id is simply not in the caller's brand); it must still leak nothing and
 * change nothing of the victim's, which the test checks the same way.
 */
import type { RouteAttack } from "./attacks";

const MIXED = "mixed request: the caller's own ids with the other organization's, so neither side owns all of it";
const NOT_IN_BRAND = "the victim's id is not in the attacker's own brand: answered with a count, 400 or 409, never with the record";
const ECHO = "the answer lists the ids that were sent as not_found, the same as for an id that does not exist";
const RESTORE = "the victim's version is not one of the attacker's brand: answered 400 (Unknown version)";

export const routes: RouteAttack[] = [
  // ---- lists of assets in the body: one of ours and one of theirs
  { route: "app/api/assets/purge/route.ts", method: "POST", name: "own brand, their asset", build: (v, a) => ({ body: { brandId: a.brandId, assetIds: [v.assetId], confirm: true } }), attackerMayPass: NOT_IN_BRAND, echoesRequestIds: ECHO, skipOwnerControl: MIXED },
  {
    route: "app/api/assets/purge/route.ts",
    method: "POST",
    name: "own brand, own and their assets",
    build: (v, a) => ({ body: { brandId: a.brandId, assetIds: [a.assetId, v.assetId], confirm: true } }),
    attackerMayPass: NOT_IN_BRAND,
    echoesRequestIds: ECHO,
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/assets/retag/route.ts",
    method: "POST",
    name: "own brand, own and their assets",
    build: (v, a) => ({ body: { brandId: a.brandId, assetIds: [a.assetId, v.assetId] } }),
    attackerMayPass: NOT_IN_BRAND,
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/assets/people/tag/route.ts",
    method: "POST",
    name: "own brand and person, own and their assets",
    build: (v, a) => ({ body: { brandId: a.brandId, personId: a.personId, assetIds: [a.assetId, v.assetId], action: "add" } }),
    attackerMayPass: NOT_IN_BRAND,
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/assets/people/tag/route.ts",
    method: "POST",
    name: "remove, own brand and person, own and their assets",
    build: (v, a) => ({ body: { brandId: a.brandId, personId: a.personId, assetIds: [a.assetId, v.assetId], action: "remove" } }),
    attackerMayPass: NOT_IN_BRAND,
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/assets/[id]/people/route.ts",
    method: "DELETE",
    name: "own asset, their person",
    build: (v, a) => ({ params: { id: a.assetId }, query: { personId: v.personId } }),
    attackerMayPass: NOT_IN_BRAND,
    skipOwnerControl: MIXED,
  },

  // ---- people of the organization: brand lists that name a brand of another organization
  {
    route: "app/api/workspace/members/route.ts",
    method: "POST",
    name: "own and their brands",
    build: (v, a) => ({ body: { email: "new.person@example.test", role: "editor", brandIds: [a.brandId, v.brandId] } }),
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/workspace/members/[userId]/route.ts",
    method: "PATCH",
    name: "limit a member of our organization to their brand",
    build: (v, a) => ({ params: { userId: a.user.userId }, body: { role: "editor", brandIds: [v.brandId] } }),
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/workspace/members/[userId]/route.ts",
    method: "PATCH",
    name: "limit a member of our organization to own and their brands",
    build: (v, a) => ({ params: { userId: a.user.userId }, body: { role: "editor", brandIds: [a.brandId, v.brandId] } }),
    skipOwnerControl: MIXED,
  },

  // ---- a version, a thread's job or a clip of theirs under our brand or thread
  {
    route: "app/api/brands/[id]/editor-style/route.ts",
    method: "POST",
    name: "own brand, restore their version",
    build: (v, a) => ({ params: { id: a.brandId }, body: { action: "restore", section: "never", versionId: v.styleVersionId! } }),
    attackerMayPass: RESTORE,
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/brands/[id]/editor-style/route.ts",
    method: "POST",
    name: "their brand, restore their version",
    build: (v) => ({ params: { id: v.brandId }, body: { action: "restore", section: "never", versionId: v.styleVersionId! } }),
  },
  {
    route: "app/api/conversations/[id]/approve/route.ts",
    method: "POST",
    name: "own thread, their job",
    build: (v, a) => ({ params: { id: a.conversationId }, body: { jobId: v.editorJobId! } }),
    attackerMayPass: "the attacker's own thread ignores a job id that is not in it (409 nothing to approve, or its own cut)",
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/conversations/[id]/final/route.ts",
    method: "POST",
    name: "own thread, their job",
    build: (v, a) => ({ params: { id: a.conversationId }, body: { jobId: v.editorJobId!, cutKey: "cut-1", size: 1000 } }),
    attackerMayPass: "the job is not the newest in the attacker's thread: 409 not_current",
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/conversations/[id]/final/route.ts",
    method: "PATCH",
    name: "own thread and job, their clip in the shots",
    build: (v, a) => ({
      params: { id: a.conversationId },
      body: { jobId: a.editorJobId!, cutKey: "cut-1", size: 1000, seconds: 12, shots: [{ mediaId: v.mediaId, in: 0, dur: 2, speed: 1, cropX: null }] },
    }),
    attackerMayPass: "the clip is not in the attacker's thread: 400 unknown_clip (or 503 before it with no storage)",
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/conversations/[id]/final/route.ts",
    method: "PATCH",
    name: "own thread, their job",
    build: (v, a) => ({
      params: { id: a.conversationId },
      body: { jobId: v.editorJobId!, cutKey: "cut-1", size: 1000, seconds: 12, shots: [{ mediaId: a.mediaId, in: 0, dur: 2, speed: 1, cropX: null }] },
    }),
    attackerMayPass: "the job is not the newest in the attacker's thread: 409 not_current",
    skipOwnerControl: MIXED,
  },
];
