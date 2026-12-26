/**
 * What a person chooses for a TikTok post, and TikTok's rules about those choices
 * (developers.tiktok.com/doc/content-sharing-guidelines): who can see it has no default, comments, Duet and Stitch
 * start off, and promotional content must be declared. Saved on the draft as `meta_json.tiktok`.
 *
 * Safe for the browser: no server imports.
 */
import { z } from "zod";

export const TIKTOK_PRIVACY = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"] as const;
export type TikTokPrivacy = (typeof TIKTOK_PRIVACY)[number];

export const TIKTOK_PRIVACY_LABELS: Record<TikTokPrivacy, string> = {
  PUBLIC_TO_EVERYONE: "Everyone",
  MUTUAL_FOLLOW_FRIENDS: "Friends (people you follow back)",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
};

export const BRANDED_NOT_PRIVATE = "Branded content visibility cannot be set to private.";

export const tiktokOptionsSchema = z
  .strictObject({
    privacy: z.enum(TIKTOK_PRIVACY),
    allowComment: z.boolean(),
    allowDuet: z.boolean(),
    allowStitch: z.boolean(),
    /** Promotes the account's own business (TikTok labels it "Promotional content"). */
    yourBrand: z.boolean(),
    /** Promotes a third party (TikTok labels it "Paid partnership"). */
    brandedContent: z.boolean(),
  })
  .refine((o) => !(o.brandedContent && o.privacy === "SELF_ONLY"), BRANDED_NOT_PRIVATE);
export type TikTokPostOptions = z.infer<typeof tiktokOptionsSchema>;

/** The account's posting limits, from TikTok's creator info. */
export interface TikTokCreator {
  username: string;
  nickname: string;
  /** The privacy levels this account may use, as TikTok names them. */
  privacyOptions: TikTokPrivacy[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  /** The longest video this account may post, in seconds; null when TikTok did not say. */
  maxSeconds: number | null;
}

/** The form in Final review. `privacy` is empty until the person picks one. */
export interface TikTokForm extends Omit<TikTokPostOptions, "privacy"> {
  privacy: TikTokPrivacy | "";
  /** The "promotes a brand, product or service" switch. */
  promotes: boolean;
}

export const EMPTY_TIKTOK_FORM: TikTokForm = {
  privacy: "", allowComment: false, allowDuet: false, allowStitch: false, promotes: false, yourBrand: false, brandedContent: false,
};

/** Why this video is too long for the account, in plain words; null when it fits or a length is not known. */
export function tiktokLengthProblem(seconds: number | null | undefined, maxSeconds: number | null): string | null {
  if (seconds == null || maxSeconds == null || seconds <= maxSeconds) return null;
  return `This TikTok account can post videos of up to ${maxSeconds} seconds. This one is ${Math.ceil(seconds)} seconds.`;
}

/** The choices to send, or what is still missing, in plain words. */
export function tiktokFormResult(form: TikTokForm, creator: TikTokCreator, seconds: number): { ok: true; options: TikTokPostOptions } | { ok: false; problem: string } {
  const tooLong = tiktokLengthProblem(seconds, creator.maxSeconds);
  if (tooLong) return { ok: false, problem: tooLong };
  if (form.promotes && !form.yourBrand && !form.brandedContent) return { ok: false, problem: "Say whether the video promotes your brand, a third party, or both." };
  if (!form.privacy || !creator.privacyOptions.includes(form.privacy)) return { ok: false, problem: "Choose who can see this video on TikTok." };
  const parsed = tiktokOptionsSchema.safeParse({
    privacy: form.privacy,
    allowComment: form.allowComment && !creator.commentDisabled,
    allowDuet: form.allowDuet && !creator.duetDisabled,
    allowStitch: form.allowStitch && !creator.stitchDisabled,
    yourBrand: form.promotes && form.yourBrand,
    brandedContent: form.promotes && form.brandedContent,
  });
  return parsed.success ? { ok: true, options: parsed.data } : { ok: false, problem: parsed.error.issues[0]?.message ?? "Check the TikTok choices." };
}

/** The choices saved on a draft (`meta_json.tiktok`), or null when there are none that can be used. */
export function tiktokOptionsOf(saved: unknown): TikTokPostOptions | null {
  const parsed = tiktokOptionsSchema.safeParse(saved);
  return parsed.success ? parsed.data : null;
}
