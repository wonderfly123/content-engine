/**
 * Asset library tools: find footage and photos (also by a person in them), read one asset's details, list the people
 * tagged in a brand's footage, and edit an asset's title, description, notes, tags and star. Uploading raw files is in
 * asset-upload.ts; delete, purge and people tagging stay in the app.
 * The same lib functions and validation as app/api/assets/** do the work.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { assetKindValues } from "@/lib/db/enums";
import { db } from "@/lib/db";
import { assets, draftAssets, drafts } from "@/lib/db/schema";
import { getAssetRow, countAssets, listPage, type AssetListRow } from "@/lib/assets/list";
import { semanticIds } from "@/lib/assets/semantic";
import { embedLater } from "@/lib/assets/embed";
import { assetSortValues, listAssetsQuerySchema, updateAssetRequestSchema } from "@/lib/assets/types";
import { viewable } from "@/lib/assets/viewable";
import { previewUrlFor } from "@/lib/assets/preview";
import { patchUserTags } from "@/lib/assets/user-tags";
import { findPerson, listPeople, peopleOfAssets, type AssetPerson } from "@/lib/assets/people";
import { defineTool } from "../registry";
import { clip, idArg, isoOrNull, openableUrl, pageOf, pagingArgs, requireBrandRecord } from "./helpers";

/** The most on-screen ranges listed per person (search lists fewer than one asset's details). */
const RANGES_IN_SEARCH = 10;
const RANGES_IN_DETAIL = 60;

/** Videos: when each tagged person is on screen (from face matching), so an editor can cut to those moments. */
function onScreenOf(people: readonly AssetPerson[], maxRanges: number) {
  return people
    .filter((p) => p.ranges && p.ranges.length > 0)
    .map((p) => ({
      person: p.name,
      personId: p.id,
      seconds: p.secondsOnScreen ?? null,
      ranges: p.ranges!.slice(0, maxRanges),
      ...(p.ranges!.length > maxRanges ? { moreRanges: p.ranges!.length - maxRanges } : {}),
      foundBy: p.source === "auto" ? "face match" : "tagged by hand, times from face match",
    }));
}

/** One asset as a list shows it: no links, no storage details. */
function summary(row: AssetListRow, people: readonly AssetPerson[], usageCount?: number, maxRanges = RANGES_IN_SEARCH) {
  const onScreen = row.kind === "video" ? onScreenOf(people, maxRanges) : [];
  const { text: description, truncated } = clip(row.description, 300);
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    description,
    ...(truncated ? { descriptionTruncated: true } : {}),
    tags: (row.tags ?? []).slice(0, 25),
    orientation: row.orientation,
    durationSec: row.durationSec,
    section: row.section,
    captureSource: row.captureSource,
    capturedAt: isoOrNull(row.capturedAt),
    event: row.eventName ? { name: row.eventName, month: row.eventMonth, client: row.client } : null,
    people: people.map((p) => p.name),
    ...(onScreen.length > 0 ? { onScreen } : {}),
    usability: row.usabilityStatus ? { status: row.usabilityStatus, score: row.usabilityScore } : null,
    starred: row.pickedAt != null,
    archived: row.archived,
    ...(row.match ? { match: row.match } : {}),
    ...(usageCount !== undefined ? { usedInDrafts: usageCount } : {}),
  };
}

export const searchAssets = defineTool({
  name: "search_assets",
  title: "Search assets",
  description:
    "Finds a brand's footage and photos by words (title, description, event, tags; also by meaning), a person in them, tags, type or sort order. Each asset lists the people tagged in it, and for videos `onScreen`: when each person is on screen ({start, end} in seconds) and for how long, so you can cut to their moments. Finished videos and posted assets are left out unless asked for.",
  feature: "assets",
  mode: "read",
  brandScoped: true,
  input: {
    query: z.string().trim().max(200).optional().describe("Words to look for."),
    tags: z.array(z.string().min(1).max(64)).max(10).optional().describe("Every tag given must be on the asset."),
    kind: z.enum(assetKindValues).optional().describe("video, image, audio, graphic or logo."),
    person: z.string().trim().min(1).max(80).optional().describe("Only assets this person is tagged in: a name or id from list_people."),
    sort: z.enum(assetSortValues).optional().describe("newest (default), oldest, score, event or captured."),
    finishedOnly: z.boolean().optional().describe("Only finished videos."),
    ...pagingArgs,
  },
  handler: async (args, ctx) => {
    const { limit, offset } = pageOf(args);
    const brandId = ctx.brand!.id;
    let personIds: string[] = [];
    if (args.person) {
      const found = await findPerson(brandId, args.person);
      if (!found.person) {
        return found.ambiguous.length > 0
          ? { error: `Several people match "${args.person}": ${found.ambiguous.join(", ")}. Use the full name or the id.` }
          : { error: `No one called "${args.person}" is tagged in this brand's footage. list_people shows who is.` };
      }
      personIds = [found.person.id];
    }
    const q = listAssetsQuerySchema.parse({
      brandId,
      search: args.query || undefined,
      person: personIds,
      tag: args.tags,
      kind: args.kind,
      sort: args.sort,
      finished: args.finishedOnly ? "true" : undefined,
      limit,
      offset,
    });
    // A search also looks by meaning; null when it cannot, and then it is keyword-only (as in the app).
    const query = { ...q, semanticIds: null as string[] | null };
    if (query.search) query.semanticIds = await semanticIds(query);
    const [rows, total] = await Promise.all([listPage(query), countAssets(query)]);
    const people = await peopleOfAssets(rows.map((r) => r.id), brandId);
    return { assets: rows.map((r) => summary(r, people.get(r.id) ?? [])), total, offset, limit, hasMore: offset + rows.length < total };
  },
});

export const getAsset = defineTool({
  name: "get_asset",
  title: "Get asset",
  description:
    "One asset's details: title, description, tags, the people tagged in it (for videos with `onScreen`: when each is on screen, {start, end} in seconds), event, quality rating, which drafts use it, and a viewing link that expires in about six hours. Use it after search_assets to look closer.",
  feature: "assets",
  mode: "read",
  brandScoped: true,
  input: { assetId: idArg("asset") },
  handler: async ({ assetId }, ctx) => {
    const { brandId, workspaceId } = await requireBrandRecord(ctx, assets, assetId);
    const row = await getAssetRow(assetId, brandId);
    if (!row) return { error: "That asset was not found." };
    const usedBy = await db
      .select({ draftId: draftAssets.draftId, channel: drafts.channel, format: drafts.format, role: draftAssets.role })
      .from(draftAssets)
      .innerJoin(drafts, eq(drafts.id, draftAssets.draftId))
      .where(and(eq(draftAssets.assetId, assetId), eq(drafts.brandId, brandId)))
      .limit(20);
    const shown = viewable(row);
    let previewUrl: string | null = null;
    try {
      previewUrl = previewUrlFor(row, workspaceId, assetId);
    } catch {
      // storage not configured: the thumbnail stands in
    }
    const notes = clip(row.notes, 1000);
    const people = (await peopleOfAssets([assetId], brandId)).get(assetId) ?? [];
    return {
      ...summary(row, people, usedBy.length, RANGES_IN_DETAIL),
      notes: notes.text,
      ...(notes.truncated ? { notesTruncated: true } : {}),
      width: row.width,
      height: row.height,
      mimeType: row.mimeType,
      source: row.source,
      createdAt: row.createdAt.toISOString(),
      aiTagging: row.describeStatus,
      links: { file: openableUrl(shown.storageUrl), thumbnail: openableUrl(shown.thumbnailUrl), preview: openableUrl(previewUrl), expiresInHours: 6 },
      usedBy,
    };
  },
});

/** The fields the asset editor's text boxes and star change; same limits as PATCH /api/assets/[id]. */
const editable = updateAssetRequestSchema.pick({ label: true, description: true, notes: true, tags: true, picked: true });

export const updateAsset = defineTool({
  name: "update_asset",
  title: "Edit asset",
  description:
    "Changes an asset's title, description, notes, tags or star. Tags are replaced as a whole list, so send the full list you want. Cannot delete, archive or move an asset.",
  feature: "assets",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    assetId: idArg("asset"),
    label: editable.shape.label.describe("The title."),
    description: editable.shape.description.describe("What the clip shows; null clears it."),
    notes: editable.shape.notes.describe("Private notes."),
    tags: editable.shape.tags.describe("The full tag list."),
    picked: editable.shape.picked.describe("true stars it, false removes the star."),
  },
  handler: async (args, ctx) => {
    const { assetId, ...fields } = args;
    const patch = editable.parse(fields);
    if (Object.values(patch).every((v) => v === undefined)) return { error: "Nothing to change: send at least one field." };
    const { brandId } = await requireBrandRecord(ctx, assets, assetId);

    const update: Partial<typeof assets.$inferInsert> = {};
    if (patch.label !== undefined) update.label = patch.label;
    if (patch.description !== undefined) update.description = patch.description;
    if (patch.notes !== undefined) update.notes = patch.notes;
    if (patch.picked !== undefined) update.pickedAt = patch.picked ? new Date() : null;
    if (patch.tags !== undefined) {
      const before = await getAssetRow(assetId, brandId);
      if (!before) return { error: "That asset was not found." };
      update.tags = patch.tags;
      // The person's (here Claude's) added tags are remembered in ai_json so a later "Tag again" keeps them.
      if (before.aiJson) update.aiJson = patchUserTags(before.aiJson, before.tags ?? [], patch.tags, patch.tags);
    }
    const [done] = await db.update(assets).set(update).where(and(eq(assets.id, assetId), eq(assets.brandId, brandId))).returning({ id: assets.id });
    if (!done) return { error: "That asset was not found." };
    // The text the search vector stands for may have changed: embed again.
    if (patch.label !== undefined || patch.description !== undefined || patch.tags !== undefined) embedLater([assetId]);
    const row = await getAssetRow(assetId, brandId);
    const people = row ? ((await peopleOfAssets([assetId], brandId)).get(assetId) ?? []) : [];
    return { ok: true, asset: row ? summary(row, people) : null };
  },
});

export const listPeopleTool = defineTool({
  name: "list_people",
  title: "List people",
  description:
    "The people tagged in a brand's footage (Assets > People: tagged by hand or found by face matching), with how many assets each is in. Use a name or id with search_assets to find footage of that person.",
  feature: "assets",
  mode: "read",
  brandScoped: true,
  handler: async (_args, ctx) => {
    const people = await listPeople(ctx.brand!.id);
    return {
      people: people.map((p) => ({ id: p.id, name: p.name, assetCount: p.assetCount, notes: clip(p.notes, 300).text || null, photo: openableUrl(p.photoUrl) })),
    };
  },
});

export const assetTools = [searchAssets, getAsset, updateAsset, listPeopleTool];
