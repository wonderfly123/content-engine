/**
 * Organic social tools: read drafts and the posts calendar, and edit a draft's caption and text.
 *
 * ABSOLUTE RULE: nothing in this file schedules, queues, publishes, approves-for-posting or deletes
 * a post, whatever the Claude switch says. The only connector tools that can reach a post are
 * accept_cut, schedule_cuts and unschedule_cut in ./posting.ts, behind the Posting switch (off unless
 * an organization admin turns it on) and for brand admins. `__tests__/organic-guard.test.ts` fails if
 * any other tool file imports scheduling or publishing code, or another tool is named like one.
 *
 * Why no create_draft: a draft is only ever made by generating it from an approved brief
 * (approve_brief in briefs.ts); there is no manual draft path in the app to stand on.
 */
import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { assets, draftAssets, drafts, posts } from "@/lib/db/schema";
import { channelValues, draftStatusValues, postStatusValues } from "@/lib/db/enums";
import { defineTool } from "../registry";
import { clip, clipFields, idArg, isoOrNull, openableUrl, pageOf, pagingArgs, requireBrandRecord, takePage } from "./helpers";

const CAPTION_MAX = 2200;
const BODY_MAX = 4000;

function titleOf(meta: { title?: string } | null): string {
  return typeof meta?.title === "string" ? meta.title : "";
}

export const listDrafts = defineTool({
  name: "list_drafts",
  title: "List drafts",
  description: "A brand's drafts, newest first, with status, channel, format and the start of the caption. Filter by status or channel. Use get_draft for the full text.",
  feature: "organic",
  mode: "read",
  brandScoped: true,
  input: {
    status: z.enum(draftStatusValues).optional(),
    channel: z.enum(channelValues).optional(),
    ...pagingArgs,
  },
  handler: async (args, ctx) => {
    const { limit, offset } = pageOf(args);
    const conds = [eq(drafts.brandId, ctx.brand!.id)];
    if (args.status) conds.push(eq(drafts.status, args.status));
    if (args.channel) conds.push(eq(drafts.channel, args.channel));
    const rows = await db
      .select({ id: drafts.id, briefId: drafts.briefId, channel: drafts.channel, format: drafts.format, status: drafts.status, caption: drafts.caption, metaJson: drafts.metaJson, createdAt: drafts.createdAt })
      .from(drafts)
      .where(and(...conds))
      .orderBy(desc(drafts.createdAt))
      .limit(limit + 1)
      .offset(offset);
    const page = takePage(rows, limit, offset);
    return {
      drafts: page.items.map((r) => {
        const caption = clip(r.caption, 200);
        return {
          id: r.id,
          briefId: r.briefId,
          title: titleOf(r.metaJson),
          channel: r.channel,
          format: r.format,
          status: r.status,
          caption: caption.text,
          ...(caption.truncated ? { captionTruncated: true } : {}),
          createdAt: r.createdAt.toISOString(),
        };
      }),
      offset,
      limit,
      hasMore: page.hasMore,
    };
  },
});

export const getDraft = defineTool({
  name: "get_draft",
  title: "Get draft",
  description: "One draft in full: caption, body text, reel shots or carousel slides, image prompts and the assets attached to it. Use it before suggesting edits.",
  feature: "organic",
  mode: "read",
  brandScoped: true,
  input: { draftId: idArg("draft") },
  handler: async ({ draftId }, ctx) => {
    const { brandId } = await requireBrandRecord(ctx, drafts, draftId);
    const [row] = await db.select().from(drafts).where(and(eq(drafts.id, draftId), eq(drafts.brandId, brandId)));
    if (!row) return { error: "That draft was not found." };
    const attached = await db
      .select({ assetId: draftAssets.assetId, slotIndex: draftAssets.slotIndex, role: draftAssets.role, label: assets.label, kind: assets.kind })
      .from(draftAssets)
      .innerJoin(assets, eq(draftAssets.assetId, assets.id))
      .where(and(eq(draftAssets.draftId, draftId), eq(assets.brandId, brandId)))
      .orderBy(asc(draftAssets.slotIndex));
    const text = clipFields({ caption: row.caption, body: row.body }, { caption: CAPTION_MAX, body: BODY_MAX });
    return {
      id: row.id,
      briefId: row.briefId,
      title: titleOf(row.metaJson),
      channel: row.channel,
      format: row.format,
      status: row.status,
      ...text,
      reelShots: row.scriptJson?.shots?.slice(0, 20).map((s) => ({ index: s.index, durationSec: s.durationSec, onScreenText: clip(s.onScreenText, 300).text })) ?? null,
      carouselSlides: row.slideJson?.slice(0, 12).map((s) => ({ index: s.index, copy: clip(s.copy, 500).text })) ?? null,
      imagePrompts: row.imagePrompts.slice(0, 10).map((p) => clip(p, 400).text),
      rejectionReason: row.rejectionReason,
      createdAt: row.createdAt.toISOString(),
      attachedAssets: attached,
    };
  },
});

export const listPosts = defineTool({
  name: "list_posts",
  title: "List posts",
  description: "A brand's scheduled and published posts in date order, with status, channel, time and caption. Filter by status, channel or a date range. Read only: it cannot schedule or change anything.",
  feature: "organic",
  mode: "read",
  brandScoped: true,
  input: {
    status: z.array(z.enum(postStatusValues)).max(4).optional().describe("queued, publishing, published or failed."),
    channels: z.array(z.enum(channelValues)).max(7).optional(),
    from: z.string().datetime().optional().describe("Scheduled on or after this time (ISO 8601)."),
    to: z.string().datetime().optional().describe("Scheduled on or before this time (ISO 8601)."),
    ...pagingArgs,
  },
  handler: async (args, ctx) => {
    const { limit, offset } = pageOf(args);
    const where = [eq(posts.brandId, ctx.brand!.id)];
    if (args.status?.length) where.push(inArray(posts.status, args.status));
    if (args.channels?.length) where.push(inArray(posts.channel, args.channels));
    if (args.from) where.push(gte(posts.scheduledFor, new Date(args.from)));
    if (args.to) where.push(lte(posts.scheduledFor, new Date(args.to)));
    const rows = await db
      .select({
        id: posts.id,
        draftId: posts.draftId,
        channel: posts.channel,
        status: posts.status,
        scheduledFor: posts.scheduledFor,
        publishedAt: posts.publishedAt,
        externalUrl: posts.externalUrl,
        publishError: posts.publishError,
        format: drafts.format,
        caption: drafts.caption,
        metaJson: drafts.metaJson,
      })
      .from(posts)
      .innerJoin(drafts, eq(drafts.id, posts.draftId))
      .where(and(...where))
      .orderBy(asc(posts.scheduledFor), desc(posts.createdAt))
      .limit(limit + 1)
      .offset(offset);
    const page = takePage(rows, limit, offset);
    return {
      posts: page.items.map((r) => {
        const caption = clip(r.caption, 300);
        return {
          id: r.id,
          draftId: r.draftId,
          title: titleOf(r.metaJson),
          channel: r.channel,
          format: r.format,
          status: r.status,
          scheduledFor: r.scheduledFor.toISOString(),
          publishedAt: isoOrNull(r.publishedAt),
          link: openableUrl(r.externalUrl),
          ...(r.publishError ? { publishError: clip(r.publishError, 300).text } : {}),
          caption: caption.text,
          ...(caption.truncated ? { captionTruncated: true } : {}),
        };
      }),
      offset,
      limit,
      hasMore: page.hasMore,
    };
  },
});

/** The text fields of a draft; same as PATCH /api/drafts/[id] minus image prompts and the "edited" status change. */
const draftTextSchema = z.object({
  caption: z.string().max(CAPTION_MAX).optional(),
  body: z.string().max(BODY_MAX).nullable().optional(),
});

export const updateDraft = defineTool({
  name: "update_draft",
  title: "Edit draft text",
  description:
    "Changes a draft's caption and/or body text. It never changes the draft's status and refuses a draft that is already scheduled or has a post, so nothing that is going out can be altered. A person approves and schedules drafts in the app.",
  feature: "organic",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    draftId: idArg("draft"),
    caption: draftTextSchema.shape.caption.describe("The new caption."),
    body: draftTextSchema.shape.body.describe("The new body text; null clears it."),
  },
  handler: async ({ draftId, ...fields }, ctx) => {
    const patch = draftTextSchema.parse(fields);
    if (patch.caption === undefined && patch.body === undefined) return { error: "Nothing to change: send a caption or a body." };
    const { brandId } = await requireBrandRecord(ctx, drafts, draftId);
    const mine = and(eq(drafts.id, draftId), eq(drafts.brandId, brandId));
    const [current] = await db.select({ status: drafts.status }).from(drafts).where(mine);
    if (!current) return { error: "That draft was not found." };
    const [post] = await db.select({ id: posts.id }).from(posts).where(eq(posts.draftId, draftId)).limit(1);
    if (current.status === "scheduled" || post) return { error: "That draft is scheduled or already has a post, so its text cannot be changed here. Change it in the app." };
    const set: { caption?: string; body?: string | null } = {};
    if (patch.caption !== undefined) set.caption = patch.caption;
    if (patch.body !== undefined) set.body = patch.body;
    await db.update(drafts).set(set).where(mine);
    const [row] = await db.select({ id: drafts.id, status: drafts.status, caption: drafts.caption, body: drafts.body }).from(drafts).where(mine);
    return { ok: true, draft: row ? { id: row.id, status: row.status, ...clipFields({ caption: row.caption, body: row.body }, { caption: CAPTION_MAX, body: BODY_MAX }) } : null };
  },
});

export const organicTools = [listDrafts, getDraft, listPosts, updateDraft];
