/** Cross-workspace attempts for Inspiration: outside creators and their reels. */
import type { RouteAttack } from "./attacks";
import type { Seeded } from "./world";

const account = (victim: Seeded) => ({ params: { id: victim.inspirationId } });

export const routes: RouteAttack[] = [
  { route: "app/api/inspiration/route.ts", method: "GET", build: (v) => ({ query: { brandId: v.brandId } }) },
  // For the victim the network is off in tests, so the lookup fails with 422: past the check, nothing written.
  { route: "app/api/inspiration/route.ts", method: "POST", build: (v) => ({ body: { brandId: v.brandId, handle: "planted.creator" } }) },
  { route: "app/api/inspiration/[id]/route.ts", method: "PATCH", build: (v) => ({ ...account(v), body: { status: "approved" } }) },
  { route: "app/api/inspiration/[id]/route.ts", method: "DELETE", build: account },
  { route: "app/api/inspiration/[id]/refresh/route.ts", method: "POST", build: account },
];
