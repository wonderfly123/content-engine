import { NextResponse, type NextRequest } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { viewable } from "@/lib/assets/viewable";
import { assets, draftAssets, drafts } from "@/lib/db/schema";
import { applyAttributeEdits, ATTRIBUTE_KEYS, type AttributeEdits } from "@/lib/assets/attributes";
import { updateAssetRequestSchema } from "@/lib/assets/types";
import { getAssetRow } from "@/lib/assets/list";
import { assetColumns } from "@/lib/assets/columns";
import { embedLater } from "@/lib/assets/embed";
import { canChangeSection } from "@/lib/assets/posted";
import { assignAssetEvent, updateEvent } from "@/lib/assets/events";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { previewUrlFor } from "@/lib/assets/preview";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function safePreview(row: Parameters<typeof previewUrlFor>[0], workspaceId: string, id: string): string | null {
  try {
    return previewUrlFor(row, workspaceId, id);
  } catch {
    return null; // storage not configured: the page falls back to the thumbnail
  }
}

export const GET = guard(async (
  _req: NextRequest,
  ctx: RouteContext,
): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId, workspaceId } = await requireOwned(assets, id);
  const row = await getAssetRow(id, brandId);
  if (!row) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const usedBy = await db
    .select({
      draftId: draftAssets.draftId,
      channel: drafts.channel,
      format: drafts.format,
      slotIndex: draftAssets.slotIndex,
      role: draftAssets.role,
    })
    .from(draftAssets)
    .innerJoin(drafts, eq(drafts.id, draftAssets.draftId))
    .where(and(eq(draftAssets.assetId, id), eq(drafts.brandId, brandId)));

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(draftAssets)
    .where(eq(draftAssets.assetId, id));

  return NextResponse.json({
    // previewUrl: a JPEG to show when the original (HEIC) is not displayable in the browser; null otherwise.
    asset: { ...viewable(row), usageCount: Number(count), previewUrl: safePreview(row, workspaceId, id) },
    usedBy,
  });
});

/** Records the tags a person added as theirs (ai_json.userTags), and forgets the ones they took off. */
function patchUserTags(ai: NonNullable<typeof assets.$inferSelect["aiJson"]>, before: readonly string[], sent: readonly string[], final: readonly string[]) {
  const added = sent.filter((t) => !before.includes(t));
  const kept = [...new Set([...(ai.userTags ?? []), ...added])].filter((t) => final.includes(t));
  const { userTags: _old, ...rest } = ai;
  return kept.length ? { ...rest, userTags: kept } : rest;
}

export const PATCH = guard(async (
  req: NextRequest,
  ctx: RouteContext,
): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const json = await req.json().catch(() => null);
  const parsed = updateAssetRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const patch = parsed.data;
  const update: Partial<typeof assets.$inferInsert> = {};
  if (patch.label !== undefined) update.label = patch.label;
  if (patch.tags !== undefined) update.tags = patch.tags;
  if (patch.archived !== undefined) update.archived = patch.archived;
  if (patch.notes !== undefined) update.notes = patch.notes;
  if (patch.description !== undefined) update.description = patch.description;
  if (patch.usabilityStatus !== undefined) update.usabilityStatus = patch.usabilityStatus;
  if (patch.usabilityScore !== undefined) update.usabilityScore = patch.usabilityScore;
  if (patch.picked !== undefined) update.pickedAt = patch.picked ? new Date() : null;
  if (patch.captureSource !== undefined) update.captureSource = patch.captureSource;
  if (patch.section !== undefined) update.section = patch.section;
  const edits: AttributeEdits = {};
  for (const key of ATTRIBUTE_KEYS) if (patch[key] !== undefined) edits[key] = patch[key];
  const touchesAttributes = Object.keys(edits).length > 0;
  const touchesEvent = patch.eventName !== undefined || patch.eventMonth !== undefined;

  if (Object.keys(update).length === 0 && !touchesEvent && !touchesAttributes) {
    return NextResponse.json({ error: "no_fields" }, { status: 400 });
  }
  const { brandId } = await requireOwned(assets, id);

  // A Posted asset stays Posted, and logos and graphics stay in the brand kit: a section change skips them (the rest of the patch applies).
  let skippedSection = false;
  if (update.section !== undefined) {
    const current = await getAssetRow(id, brandId);
    if (current && !canChangeSection(current)) {
      delete update.section;
      skippedSection = true;
    }
  }

  // Tags and shot attributes move together: a changed attribute swaps its tag, and the person's choices are written
  // into ai_json so a later "Tag again" keeps them (lib/assets/retag.ts).
  if (touchesAttributes || patch.tags !== undefined) {
    const before = await getAssetRow(id, brandId);
    if (!before) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const base = patch.tags ?? before.tags ?? [];
    if (touchesAttributes) {
      const next = applyAttributeEdits(base, before.aiJson ?? null, edits);
      update.tags = next.tags;
      update.aiJson = patchUserTags(next.aiJson, before.tags ?? [], base, next.tags);
    } else if (before.aiJson) {
      update.aiJson = patchUserTags(before.aiJson, before.tags ?? [], base, base);
    }
  }

  if (Object.keys(update).length > 0) {
    const [row] = await db
      .update(assets)
      .set(update)
      .where(and(eq(assets.id, id), eq(assets.brandId, brandId)))
      .returning({ id: assets.id });
    if (!row) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
  }
  // The event's name and month live on the event, not the asset: naming an event files the asset under it
  // (made if new); a month alone edits the month of the asset's event, for all its assets.
  if (patch.eventName !== undefined) {
    await assignAssetEvent(id, brandId, patch.eventName, patch.eventMonth);
  } else if (patch.eventMonth !== undefined) {
    const current = await getAssetRow(id, brandId);
    if (current?.eventId) await updateEvent(current.eventId, brandId, { month: patch.eventMonth });
  }
  // The text the search vector stands for (title, description, tags, shot attributes, event, finished) may have changed: embed again after the answer.
  if (patch.label !== undefined || patch.description !== undefined || patch.tags !== undefined || patch.section !== undefined || touchesAttributes || patch.eventName !== undefined) embedLater([id]);
  const row = await getAssetRow(id, brandId);
  if (!row) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({ asset: viewable(row), ...(skippedSection ? { skipped: ["section"] } : {}) });
});

/**
 * DELETE — soft-archive only. Real deletion happens (if ever) via an admin
 * sweep, because `draft_assets.asset_id` uses `ON DELETE RESTRICT`.
 */
export const DELETE = guard(async (
  _req: NextRequest,
  ctx: RouteContext,
): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const { brandId } = await requireOwned(assets, id);
  const [row] = await db
    .update(assets)
    .set({ archived: true })
    .where(and(eq(assets.id, id), eq(assets.brandId, brandId)))
    .returning(assetColumns);
  if (!row) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({ asset: row });
});
