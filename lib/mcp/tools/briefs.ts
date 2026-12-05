/**
 * Brief tools: read briefs, and approve or reject one. Approving is the app's own "Approve" button:
 * it marks the brief approved and generates one draft from it (an AI call on the workspace's own
 * key, so it costs usage). The draft lands in pending review. Nothing is scheduled or posted.
 */
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { briefs, drafts, icps } from "@/lib/db/schema";
import { briefStatusValues, channelValues } from "@/lib/db/enums";
import { recordEvent } from "@/lib/pipelines/events";
import { approveBriefAndGenerateDraft } from "@/lib/pipelines/drafts";
import { assertBriefTransition } from "@/lib/pipelines/state";
import { defineTool } from "../registry";
import { clip, idArg, isoOrNull, pageOf, pagingArgs, requireBrandRecord, takePage } from "./helpers";

type BriefRow = typeof briefs.$inferSelect;

function summary(r: BriefRow) {
  return {
    id: r.id,
    title: r.title,
    channel: r.channel,
    format: r.format,
    status: r.status,
    hook: clip(r.hook, 300).text,
    targetPublishDate: r.targetPublishDate,
    createdAt: r.createdAt.toISOString(),
  };
}

export const listBriefs = defineTool({
  name: "list_briefs",
  title: "List briefs",
  description: "A brand's content briefs, newest first, with title, channel, format, status and hook. Filter by status (pending_review, approved, edited, rejected) or channel.",
  feature: "briefs",
  mode: "read",
  brandScoped: true,
  input: { status: z.enum(briefStatusValues).optional(), channel: z.enum(channelValues).optional(), ...pagingArgs },
  handler: async (args, ctx) => {
    const { limit, offset } = pageOf(args);
    const conds = [eq(briefs.brandId, ctx.brand!.id)];
    if (args.status) conds.push(eq(briefs.status, args.status));
    if (args.channel) conds.push(eq(briefs.channel, args.channel));
    const rows = await db.select().from(briefs).where(and(...conds)).orderBy(desc(briefs.createdAt)).limit(limit + 1).offset(offset);
    const page = takePage(rows, limit, offset);
    return { briefs: page.items.map(summary), offset, limit, hasMore: page.hasMore };
  },
});

export const getBrief = defineTool({
  name: "get_brief",
  title: "Get brief",
  description: "One brief in full: hook, angle, key message, hashtags, call to action, audience and review status, and the draft made from it if there is one.",
  feature: "briefs",
  mode: "read",
  brandScoped: true,
  input: { briefId: idArg("brief") },
  handler: async ({ briefId }, ctx) => {
    const { brandId } = await requireBrandRecord(ctx, briefs, briefId);
    const [row] = await db.select().from(briefs).where(and(eq(briefs.id, briefId), eq(briefs.brandId, brandId)));
    if (!row) return { error: "That brief was not found." };
    const [icp] = row.icpId ? await db.select({ name: icps.name }).from(icps).where(and(eq(icps.id, row.icpId), eq(icps.brandId, brandId))) : [];
    const [draft] = await db.select({ id: drafts.id, status: drafts.status }).from(drafts).where(and(eq(drafts.briefId, briefId), eq(drafts.brandId, brandId)));
    return {
      ...summary(row),
      angle: clip(row.angle, 1500).text,
      keyMessage: clip(row.keyMessage, 1500).text,
      suggestedHashtags: row.suggestedHashtags.slice(0, 30),
      suggestedCta: row.suggestedCta,
      audience: icp?.name ?? null,
      rejectionReason: row.rejectionReason,
      reviewedAt: isoOrNull(row.reviewedAt),
      draft: draft ?? null,
    };
  },
});

export const approveBrief = defineTool({
  name: "approve_brief",
  title: "Approve brief",
  description:
    "Approves a brief that is waiting for review and generates one draft from it with the organization's AI key, which spends AI usage. The draft lands in pending review; nothing is scheduled or posted, a person still approves and schedules it in the app.",
  feature: "briefs",
  mode: "write",
  minRole: "brand_admin",
  brandScoped: true,
  input: { briefId: idArg("brief") },
  handler: async ({ briefId }, ctx) => {
    await requireBrandRecord(ctx, briefs, briefId);
    try {
      const result = await approveBriefAndGenerateDraft(briefId, { actor: "user" });
      return { ok: true, draftId: result.draftId, briefId: result.briefId, channel: result.channel, format: result.format };
    } catch (err) {
      // The same refusals the Approve button shows: wrong status, no AI key connected, a draft already exists.
      return { ok: false, error: (err as Error).message };
    }
  },
});

export const rejectBrief = defineTool({
  name: "reject_brief",
  title: "Reject brief",
  description: "Rejects a brief that is waiting for review, with a short reason. Nothing is generated or posted.",
  feature: "briefs",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: { briefId: idArg("brief"), reason: z.string().trim().min(1).max(500).describe("Why it is rejected.") },
  handler: async ({ briefId, reason }, ctx) => {
    const { brandId } = await requireBrandRecord(ctx, briefs, briefId);
    const mine = and(eq(briefs.id, briefId), eq(briefs.brandId, brandId));
    const [row] = await db.select({ status: briefs.status }).from(briefs).where(mine);
    if (!row) return { ok: false, error: "That brief was not found." };
    try {
      assertBriefTransition(row.status, "rejected");
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    await db.update(briefs).set({ status: "rejected", rejectionReason: reason, reviewedAt: new Date() }).where(mine);
    await recordEvent({ entityType: "brief", entityId: briefId, brandId, fromStatus: row.status, toStatus: "rejected", actor: "user", note: reason });
    return { ok: true };
  },
});

export const briefTools = [listBriefs, getBrief, approveBrief, rejectBrief];
