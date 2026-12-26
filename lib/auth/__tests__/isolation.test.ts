/**
 * The coverage map for organization isolation. All isolation lives in application code (the database has
 * row security on and no policies), so the cross-organization suite is the safety net:
 *   - app/api/__tests__/separation.test.ts runs every attack in app/api/__tests__/separation/ as a member
 *     (organization admin) of organization A against organization B's ids, and checks it is refused, leaks
 *     nothing and changes nothing;
 *   - app/api/__tests__/brand-access.test.ts runs the same attacks as a member limited to one brand against
 *     another brand of their own organization.
 *
 * This file keeps that suite complete: it discovers every route file under app/api from disk, and fails for any
 * route + method that is neither attacked by the suite (at least one attack that must be refused) nor on the
 * skip list below with its reason. Add a route and this fails until you add an attack for it in
 * app/api/__tests__/separation/attacks-*.ts or a skip entry with a one-line reason.
 *
 * Routes the suite attacks only with a forged or missing key (upload links under /api/u, watch links under
 * /api/w, worker callbacks under /api/media and /api/editor, the connector /api/mcp, the Salesmsg webhook) and
 * the Nekter Support routes under /api/support count as attacked: their attacks must be refused for a signed-in
 * member, and they are listed with their reason in those files.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

import { ROUTE_ATTACKS } from "@/app/api/__tests__/separation/index";

const ROOT = path.resolve(__dirname, "../../..");
const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") out.push(...routeFiles(rel));
    } else if (entry.name === "route.ts") out.push(rel);
  }
  return out.sort();
}

/** Every `METHOD route-file` under app/api, found on disk. */
const ROUTES = routeFiles("app/api").flatMap((file) => {
  const source = readFileSync(path.join(ROOT, file), "utf8");
  return METHODS.filter((m) => new RegExp(`export\\s+(?:async\\s+function|const)\\s+${m}\\b`).test(source)).map((m) => `${m} ${file}`);
});

const CRON = "authenticated by the cron secret (withCronAuth), never by a session; refused without it (checked in separation.test.ts, cron routes)";
const OWN_ORGANIZATION = "takes no brand or record id: it acts on the caller's own organization only (the suite still calls it as the attacker and checks nothing of the victim's leaks or changes)";

/** Route + method that the suite does not attack with a must-be-refused request, each with the reason. */
const SKIPPED: Record<string, string> = {
  "GET app/api/cron/ads-insights/route.ts": CRON,
  "GET app/api/cron/analytics-cold/route.ts": CRON,
  "GET app/api/cron/analytics-hot/route.ts": CRON,
  "GET app/api/cron/briefs/route.ts": CRON,
  "GET app/api/cron/comment-replies/route.ts": CRON,
  "GET app/api/cron/comment-sweep/route.ts": CRON,
  "GET app/api/cron/connections/route.ts": CRON,
  "GET app/api/cron/inspiration/route.ts": CRON,
  "GET app/api/cron/jobs-retry/route.ts": CRON,
  "GET app/api/cron/media-retention/route.ts": CRON,
  "GET app/api/cron/patterns/route.ts": CRON,
  "GET app/api/cron/publish/route.ts": CRON,
  "GET app/api/cron/spend-alerts/route.ts": CRON,
  "GET app/api/brands/route.ts": OWN_ORGANIZATION,
  "POST app/api/brands/route.ts": OWN_ORGANIZATION,
  "GET app/api/workspace/members/route.ts": OWN_ORGANIZATION,
  "GET app/api/workspace/mcp-access/route.ts": OWN_ORGANIZATION,
  "PUT app/api/workspace/mcp-access/route.ts": OWN_ORGANIZATION,
};

/** Route + method with at least one attack the suite requires to be refused. */
const ATTACKED = new Set(ROUTE_ATTACKS.filter((a) => !a.attackerMayPass).map((a) => `${a.method} ${a.route}`));

describe("every API route is attacked by the cross-organization suite, or skipped with a reason", () => {
  it("finds the routes", () => {
    expect(ROUTES.length).toBeGreaterThan(100);
  });

  it("has no route + method that is neither attacked nor skipped", () => {
    const unmapped = ROUTES.filter((key) => !ATTACKED.has(key) && !(key in SKIPPED));
    expect(unmapped, "add an attack in app/api/__tests__/separation/ or a SKIPPED entry with its reason").toEqual([]);
  });

  it("only skips routes that exist and are not attacked (an attacked route needs no skip entry)", () => {
    const stale = Object.keys(SKIPPED).filter((key) => !ROUTES.includes(key) || ATTACKED.has(key));
    expect(stale).toEqual([]);
  });

  it("gives every skip a one-line reason", () => {
    for (const [key, reason] of Object.entries(SKIPPED)) {
      expect(reason.trim().length, key).toBeGreaterThan(10);
      expect(reason, key).not.toMatch(/\n/);
    }
  });

  it("has no attack aimed at a route or method that does not exist", () => {
    const known = new Set(ROUTES);
    expect(ROUTE_ATTACKS.map((a) => `${a.method} ${a.route}`).filter((key) => !known.has(key))).toEqual([]);
  });
});
