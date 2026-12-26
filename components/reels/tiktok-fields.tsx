"use client";

import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { Switch } from "@/components/ui/switch";
import { BRANDED_NOT_PRIVATE, TIKTOK_PRIVACY_LABELS, type TikTokCreator, type TikTokForm, type TikTokPrivacy } from "@/lib/publishing/tiktok-options";
import { cn } from "@/lib/utils";

export type Platform = "instagram" | "tiktok";

const PLATFORMS: { value: Platform; label: string }[] = [{ value: "instagram", label: "Instagram" }, { value: "tiktok", label: "TikTok" }];

/** Instagram or TikTok, in Final review. Only shown when the brand has a connected TikTok account. */
export function PlatformChoice({ value, onChange, disabled }: { value: Platform; onChange: (p: Platform) => void; disabled?: boolean }) {
  return (
    <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
      <legend className="mb-1 text-xs font-medium text-muted-foreground">Post to</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {PLATFORMS.map((p) => (
          <label key={p.value} className={cn("flex cursor-pointer items-center gap-2 rounded-md border p-2 text-sm font-medium", value === p.value && "border-foreground")}>
            <input type="radio" name="platform" checked={value === p.value} onChange={() => onChange(p.value)} />
            {p.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const link = "underline underline-offset-2 hover:text-foreground";
const MUSIC = <a className={link} href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noreferrer">Music Usage Confirmation</a>;
const BRANDED = <a className={link} href="https://www.tiktok.com/legal/page/global/bc-policy/en" target="_blank" rel="noreferrer">Branded Content Policy</a>;

/** The line TikTok requires next to the button that posts. */
export function TikTokConsent({ branded }: { branded: boolean }) {
  return (
    <p className="text-xs text-muted-foreground">
      By posting, you agree to TikTok&apos;s {branded && <>{BRANDED} and </>}{MUSIC}. After it posts, it may take a few minutes for the video to process and be visible on the profile.
    </p>
  );
}

/**
 * The choices TikTok requires a person to make for each post (developers.tiktok.com/doc/content-sharing-guidelines):
 * the account it goes to, who can see it (nothing chosen for them), comments, Duet and Stitch (off until turned on, greyed
 * when the account has them off), and whether it is promotional.
 */
export function TikTokFields({ id, creator, value, onChange, disabled }: { id: string; creator: TikTokCreator; value: TikTokForm; onChange: (v: TikTokForm) => void; disabled?: boolean }) {
  const set = (patch: Partial<TikTokForm>) => onChange({ ...value, ...patch });
  // TikTok does not allow paid partnerships on a private video, so that choice goes away.
  const privacies = creator.privacyOptions.filter((p) => !(value.brandedContent && p === "SELF_ONLY"));
  const setBranded = (on: boolean) => set({ brandedContent: on, ...(on && value.privacy === "SELF_ONLY" ? { privacy: "" as const } : {}) });
  const interactions = [
    { key: "allowComment", label: "Comments", off: creator.commentDisabled },
    { key: "allowDuet", label: "Duet", off: creator.duetDisabled },
    { key: "allowStitch", label: "Stitch", off: creator.stitchDisabled },
  ] as const;
  const label = value.brandedContent ? "Paid partnership" : value.yourBrand ? "Promotional content" : null;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">Posting to <span className="font-medium">{creator.nickname || creator.username}</span>{creator.username && <span className="text-muted-foreground"> @{creator.username}</span>}</p>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-privacy`} className="text-xs font-medium text-muted-foreground">Who can see this video</Label>
        <OptionSelect id={`${id}-privacy`} value={value.privacy} onChange={(v) => set({ privacy: v as TikTokPrivacy })} placeholder="Choose who can see it" className="w-full" disabled={disabled}
          options={privacies.map((p) => ({ value: p, label: TIKTOK_PRIVACY_LABELS[p] }))} />
        {value.brandedContent && <p className="text-xs text-muted-foreground">{BRANDED_NOT_PRIVATE}</p>}
      </div>

      <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
        <legend className="mb-1 text-xs font-medium text-muted-foreground">Let people use</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {interactions.map((i) => (
            <label key={i.key} className={cn("flex items-center gap-1.5 text-sm", i.off && "text-muted-foreground opacity-60")}>
              <input type="checkbox" checked={value[i.key] && !i.off} disabled={i.off} onChange={(e) => set({ [i.key]: e.target.checked })} />
              {i.label}
            </label>
          ))}
        </div>
        {interactions.some((i) => i.off) && <p className="text-xs text-muted-foreground">Greyed out: turned off in the account&apos;s TikTok settings.</p>}
      </fieldset>

      <div className="flex flex-col gap-2 rounded-md border p-2">
        <div className="flex items-start justify-between gap-3">
          <Label htmlFor={`${id}-promotes`} className="flex flex-col items-start gap-0.5 text-sm">
            Disclose video content
            <span className="text-xs font-normal text-muted-foreground">Turn on if this video promotes goods or services in exchange for something of value. It can promote you, a third party, or both.</span>
          </Label>
          <Switch id={`${id}-promotes`} checked={value.promotes} disabled={disabled} onCheckedChange={(on) => set({ promotes: on, ...(on ? {} : { yourBrand: false, brandedContent: false }) })} />
        </div>
        {value.promotes && (
          <>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={value.yourBrand} disabled={disabled} onChange={(e) => set({ yourBrand: e.target.checked })} />
              <span>Your brand<span className="block text-xs text-muted-foreground">You are promoting yourself or your own business.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={value.brandedContent} disabled={disabled} onChange={(e) => setBranded(e.target.checked)} />
              <span>Branded content<span className="block text-xs text-muted-foreground">You are promoting another brand or a third party.</span></span>
            </label>
            {label && <p className="text-xs text-muted-foreground">Your video will be labeled as &quot;{label}&quot;. This cannot be changed once it is posted.</p>}
          </>
        )}
      </div>
    </div>
  );
}
