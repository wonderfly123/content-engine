/**
 * Brand tools: read the brand's profile (description, voice, audiences, compiled editor style) in
 * one call, and change its description and free-form voice text. Both go through the same fields and
 * limits as Settings > Persona & Voice (profileSchema). Renaming, the slug and status stay in the
 * app; those are the workspace owner's and no tool here touches them.
 */
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { brands, icps } from "@/lib/db/schema";
import { brandVoice } from "@/lib/editor/brand-voice";
import { brandStyleFile } from "@/lib/editor/style-store";
import { recordEvent } from "@/lib/pipelines/events";
import { defineTool } from "../registry";
import { clip } from "./helpers";

const STYLE_MAX = 8000;

export const getBrandProfile = defineTool({
  name: "get_brand_profile",
  title: "Brand profile",
  description:
    "A brand's description, voice (the text the video editor and drafts work from), audiences (ICPs) and compiled editor style, in one response. Use it before writing anything in the brand's voice.",
  feature: "brand",
  mode: "read",
  brandScoped: true,
  handler: async (_args, ctx) => {
    const brandId = ctx.brand!.id;
    const [brand] = await db.select().from(brands).where(eq(brands.id, brandId));
    if (!brand) return { error: "That brand was not found." };
    const [audiences, style] = await Promise.all([
      db.select().from(icps).where(eq(icps.brandId, brandId)).orderBy(asc(icps.createdAt)),
      brandStyleFile(brandId, brand.name),
    ]);
    const styleText = clip(style, STYLE_MAX);
    return {
      brand: { id: brand.id, slug: brand.slug, name: brand.name },
      description: brand.description,
      freeformVoice: brand.voiceFreeform,
      voice: brandVoice(brand),
      audiences: audiences.slice(0, 20).map((i) => ({
        id: i.id,
        name: i.name,
        isDefault: i.isDefault,
        description: clip(i.description, 600).text,
        painPoints: i.painPoints.slice(0, 10),
        whereTheyHangOut: clip(i.whereTheyHangOut, 400).text,
        contentTheyEngageWith: clip(i.contentTheyEngageWith, 400).text,
      })),
      editorStyle: style ? { text: styleText.text, ...(styleText.truncated ? { truncated: true } : {}) } : null,
    };
  },
});

/** The Persona & Voice tab's limits (profileSchema in lib/onboarding/types.ts): the tagline, which is the brand description, and the free-form voice. */
export const DESCRIPTION_MAX = 280;
export const VOICE_MAX = 8000;
const description = z.string().trim().max(DESCRIPTION_MAX).describe("The brand's one-line description (tagline), up to 280 characters.").optional();
const voiceFreeform = z.string().trim().max(VOICE_MAX).describe("How the brand sounds, in plain words, up to 8000 characters.").optional();

export const updateBrandVoice = defineTool({
  name: "update_brand_voice",
  title: "Update brand voice",
  description:
    "Rewrites a brand's one-line description (up to 280 characters) and/or its free-form voice text (up to 8000), the two text boxes on Settings > Persona & Voice. Send only what should change; the text replaces what is there. Tone sliders, examples, facts and the brand's name are left alone.",
  feature: "brand",
  mode: "write",
  minRole: "brand_admin",
  brandScoped: true,
  input: { description, voiceFreeform },
  handler: async (patch, ctx) => {
    if (patch.description === undefined && patch.voiceFreeform === undefined) return { error: "Nothing to change: send a description and/or voiceFreeform." };
    const brandId = ctx.brand!.id;
    const [current] = await db.select({ personaJson: brands.personaJson }).from(brands).where(eq(brands.id, brandId));
    if (!current) return { error: "That brand was not found." };
    const set: Partial<typeof brands.$inferInsert> = { updatedAt: new Date() };
    // As on the Persona tab, the tagline is both the description and the persona's mission.
    if (patch.description !== undefined) {
      set.description = patch.description;
      set.personaJson = { ...(current.personaJson ?? {}), mission: patch.description };
    }
    if (patch.voiceFreeform !== undefined) set.voiceFreeform = patch.voiceFreeform;
    await db.update(brands).set(set).where(and(eq(brands.id, brandId)));
    await recordEvent({ entityType: "brand", entityId: brandId, brandId, actor: "user", note: "Persona & Voice text updated through the Claude connector" });
    return { ok: true, changed: [...(patch.description !== undefined ? ["description"] : []), ...(patch.voiceFreeform !== undefined ? ["voiceFreeform"] : [])] };
  },
});

export const brandTools = [getBrandProfile, updateBrandVoice];
