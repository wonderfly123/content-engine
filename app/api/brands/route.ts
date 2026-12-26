/**
 * /api/brands
 *   GET  → list brands (id, name, slug, status, chatsEnabled, commentRepliesEnabled, appColors, role) — drives sidebar switcher
 *          and onboarding entry "Continue setup" list — plus `role`, the caller's role in their
 *          home workspace (the UI hides owner-only controls with it; the server enforces them).
 *   POST → create a draft brand from { websiteUrl?, description? } (workspace owner only).
 *
 * Brand isolation: lists only the brands the caller may see (a staff member's brand list, across
 * every workspace they belong to); creates in the caller's own workspace.
 * Per-brand reads MUST go through /api/brands/[id].
 */

import { NextResponse } from "next/server";
import { desc, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { brands, events } from "@/lib/db/schema";
import { createBrandSchema } from "@/lib/onboarding/types";
import { callerMemberships, guard, listBrandIds, requireOrganizationAdmin, requireUser } from "@/lib/auth/workspace";
import { readAppColors } from "@/lib/brands/app-colors";
import { chatsEnabled } from "@/lib/brands/chats";
import { commentReplySettings } from "@/lib/comment-replies/types";

export const runtime = "nodejs";

export const GET = guard(async () => {
  const user = await requireUser();
  const memberships = await callerMemberships(user);
  const roleIn = new Map(memberships.map((m) => [m.workspaceId, m.role]));
  const role = memberships[0]?.role ?? null;
  const brandIds = await listBrandIds();
  if (brandIds.length === 0) return NextResponse.json({ brands: [], role });
  try {
    const rows = await db
      .select({
        workspaceId: brands.workspaceId,
        id: brands.id,
        name: brands.name,
        slug: brands.slug,
        status: brands.status,
        createdAt: brands.createdAt,
        updatedAt: brands.updatedAt,
        settings: brands.settingsJson,
      })
      .from(brands)
      .where(inArray(brands.id, brandIds))
      .orderBy(desc(brands.updatedAt));
    // Only the Chats and comment replies switches and the app colours leave with the list, never the rest of the settings.
    return NextResponse.json({
      brands: rows.map(({ settings, workspaceId, ...row }) => ({ ...row, chatsEnabled: chatsEnabled(settings), commentRepliesEnabled: commentReplySettings(settings?.commentReplies).enabled, appColors: readAppColors(settings), role: roleIn.get(workspaceId) ?? "editor" })),
      role,
    });
  } catch (err) {
    return NextResponse.json(
      { error: "Failed to list brands", detail: (err as Error).message },
      { status: 500 },
    );
  }
});

export const POST = guard(async (req: Request) => {
  const { workspaceId } = await requireOrganizationAdmin();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createBrandSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.flatten() },
      { status: 422 },
    );
  }

  // Draft brand: name/slug provisional until Step 3.
  const provisionalName =
    parsed.data.websiteUrl
      ? new URL(parsed.data.websiteUrl).hostname.replace(/^www\./, "")
      : "Untitled brand";
  // Provisional slug must be unique; suffix with timestamp to avoid clashes
  // with existing rows. User edits this in Step 3.
  const slug = `draft-${Date.now().toString(36)}`;

  try {
    const [row] = await db
      .insert(brands)
      .values({
        workspaceId,
        name: provisionalName,
        slug,
        status: "draft",
        websiteUrl: parsed.data.websiteUrl ?? null,
        description: parsed.data.description ?? "",
        settingsJson: { onboarding: { currentStep: 2 } },
      })
      .returning({ id: brands.id, slug: brands.slug });

    if (!row) {
      return NextResponse.json(
        { error: "Failed to create brand" },
        { status: 500 },
      );
    }

    await db.insert(events).values({
      entityType: "brand",
      entityId: row.id,
      brandId: row.id,
      toStatus: "draft",
      actor: "user",
      note: "Onboarding step 1: created draft brand",
    });

    return NextResponse.json({ id: row.id, slug: row.slug }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: "Insert failed", detail: (err as Error).message },
      { status: 500 },
    );
  }
});
