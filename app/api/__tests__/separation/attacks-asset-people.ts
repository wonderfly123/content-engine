/**
 * Cross-workspace attempts for the people in a brand's footage (Assets > People) and their tags on assets.
 * Not Settings > People (workspace members), which is in attacks-brands.ts.
 */
import type { RouteAttack } from "./attacks";
import type { Seeded } from "./world";

const MIXED = "mixed request: it names the attacker's own record and the victim's, so neither side owns all of it";
const personParam = (victim: Seeded) => ({ params: { id: victim.personId } });

export const routes: RouteAttack[] = [
  { route: "app/api/assets/people/route.ts", method: "GET", build: (v) => ({ query: { brandId: v.brandId } }) },
  { route: "app/api/assets/people/route.ts", method: "POST", build: (v) => ({ body: { brandId: v.brandId, name: "Planted person" } }) },
  { route: "app/api/assets/people/[id]/route.ts", method: "PATCH", build: (v) => ({ ...personParam(v), body: { name: "Taken over", notes: "taken over" } }) },
  { route: "app/api/assets/people/[id]/route.ts", method: "DELETE", build: personParam },
  // For the victim this answers 503 in tests (no storage configured): past the check, nothing written.
  { route: "app/api/assets/people/[id]/photo/route.ts", method: "POST", build: (v) => ({ ...personParam(v), body: { action: "start", filename: "face.jpg", contentType: "image/jpeg", size: 1000 } }) },
  { route: "app/api/assets/people/[id]/photo/route.ts", method: "DELETE", build: personParam },
  // The extra reference photos. A start for the victim answers 503 (no storage in tests); a delete must not touch their row.
  { route: "app/api/assets/people/[id]/photos/route.ts", method: "GET", build: personParam },
  { route: "app/api/assets/people/[id]/photos/route.ts", method: "POST", build: (v) => ({ ...personParam(v), body: { action: "start", filename: "face.jpg", contentType: "image/jpeg", size: 1000 } }) },
  { route: "app/api/assets/people/[id]/photos/route.ts", method: "DELETE", build: (v) => ({ ...personParam(v), query: { photoId: v.personPhotoId } }) },
  {
    route: "app/api/assets/people/[id]/photos/route.ts",
    method: "DELETE",
    name: "own person, their photo",
    build: (v, a) => ({ params: { id: a.personId }, query: { photoId: v.personPhotoId } }),
    skipOwnerControl: MIXED,
  },

  // ---- one asset
  { route: "app/api/assets/[id]/people/route.ts", method: "POST", build: (v) => ({ params: { id: v.assetId }, body: { personId: v.personId } }) },
  { route: "app/api/assets/[id]/people/route.ts", method: "DELETE", build: (v) => ({ params: { id: v.assetId }, query: { personId: v.personId } }) },
  {
    route: "app/api/assets/[id]/people/route.ts",
    method: "POST",
    name: "own asset, their person",
    build: (v, a) => ({ params: { id: a.assetId }, body: { personId: v.personId } }),
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/assets/[id]/people/route.ts",
    method: "POST",
    name: "their asset, own person",
    build: (v, a) => ({ params: { id: v.assetId }, body: { personId: a.personId } }),
    skipOwnerControl: MIXED,
  },

  // ---- many assets
  { route: "app/api/assets/people/tag/route.ts", method: "POST", build: (v) => ({ body: { brandId: v.brandId, personId: v.personId, assetIds: [v.assetId], action: "add" } }) },
  { route: "app/api/assets/people/tag/route.ts", method: "POST", name: "remove", build: (v) => ({ body: { brandId: v.brandId, personId: v.personId, assetIds: [v.assetId], action: "remove" } }) },
  {
    route: "app/api/assets/people/tag/route.ts",
    method: "POST",
    name: "own brand, their person",
    build: (v, a) => ({ body: { brandId: a.brandId, personId: v.personId, assetIds: [a.assetId], action: "add" } }),
    skipOwnerControl: MIXED,
  },
  {
    route: "app/api/assets/people/tag/route.ts",
    method: "POST",
    name: "own brand and person, their asset",
    build: (v, a) => ({ body: { brandId: a.brandId, personId: a.personId, assetIds: [v.assetId], action: "add" } }),
    attackerMayPass: "names the attacker's own brand and person; the victim's asset is not in that brand, so it is skipped (done: 0, skipped: 1)",
    skipOwnerControl: MIXED,
  },
];
