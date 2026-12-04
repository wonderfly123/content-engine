/** The real database behind report_problem (see problems.ts for the logic and the fake used in tests). */
import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import { visibleBrandIds } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";
import type { BrandLookup, ProblemStore } from "./problems";

const { editorErrors, brands } = schema;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dbProblemStore: ProblemStore = {
  async save(row, limit, since) {
    return db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`editor_errors:${row.userId}`}))`);
      const [counted] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(editorErrors)
        .where(and(eq(editorErrors.userId, row.userId), gt(editorErrors.createdAt, since)));
      if ((counted?.n ?? 0) >= limit) return false;
      await tx.insert(editorErrors).values(row);
      return true;
    });
  },
};

/** A brand of the caller's by slug or id: only among the brands they can reach. */
export function brandLookupFor(userId: string): BrandLookup {
  return async (ref) => {
    const ids = await visibleBrandIds(userId);
    if (ids.length === 0) return null;
    const match = UUID.test(ref) ? or(eq(brands.id, ref), eq(brands.slug, ref)) : eq(brands.slug, ref);
    const [row] = await db
      .select({ id: brands.id, workspaceId: brands.workspaceId })
      .from(brands)
      .where(and(inArray(brands.id, ids), match))
      .limit(1);
    return row ?? null;
  };
}
