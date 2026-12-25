/**
 * The Pages the chooser lists, carried from the OAuth callback in a short-lived httpOnly cookie.
 * Names and ids only, never tokens. It is validated again on read.
 */
import { z } from "zod";
import { META_PAGE_ID } from "./meta-connect";

export const META_CHOICES_COOKIE = "ce_meta_pages";
export const META_CHOOSER_PATH = "/connect/meta/choose";

/** Browsers drop a cookie past about 4096 bytes. */
const MAX_VALUE_LENGTH = 3800;

const choicesSchema = z.object({
  brandId: z.string().uuid(),
  pages: z.array(z.object({ id: z.string().regex(META_PAGE_ID), name: z.string().min(1) })).min(1),
});

export type MetaPageChoices = z.infer<typeof choicesSchema>;

/** Names are shortened as far as needed for the list to fit. */
export function encodePageChoices({ brandId, pages }: MetaPageChoices): string {
  let value = "";
  for (let length = 80; length >= 10; length -= 10) {
    const short = pages.map((p) => ({ id: p.id, name: Array.from(p.name).slice(0, length).join("") }));
    value = Buffer.from(JSON.stringify({ brandId, pages: short }), "utf8").toString("base64url");
    if (value.length <= MAX_VALUE_LENGTH) break;
  }
  return value;
}

/** The choices for this brand, or null when the cookie is missing, malformed or another brand's. */
export function decodePageChoices(value: string | undefined, brandId: string): MetaPageChoices | null {
  if (!value) return null;
  try {
    const parsed = choicesSchema.safeParse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
    return parsed.success && parsed.data.brandId === brandId ? parsed.data : null;
  } catch {
    return null;
  }
}
