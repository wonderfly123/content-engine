"use client";

import { useState } from "react";
import { useTikTokAccount, useTikTokCreator } from "@/lib/connections/tiktok-client";
import { EMPTY_TIKTOK_FORM, tiktokFormResult, type TikTokForm, type TikTokPostOptions } from "@/lib/publishing/tiktok-options";
import { useBrandStore } from "@/lib/stores/brand-store";
import { PlatformChoice, TikTokConsent, TikTokFields, type Platform } from "./tiktok-fields";

export interface TikTokPost {
  /** The video goes to TikTok instead of Instagram. */
  on: boolean;
  /** What to send; null while something is missing. */
  options: TikTokPostOptions | null;
  /** What is missing, in plain words. */
  problem: string | null;
  /** The Instagram or TikTok choice; null when the brand has no connected TikTok. */
  chooser: React.ReactNode;
  fields: React.ReactNode;
  consent: React.ReactNode;
}

/** Final review's TikTok side: the platform choice, TikTok's own choices, and whether they are complete. */
export function useTikTokPost({ id, seconds, disabled, canApprove }: { id: string; seconds: number; disabled: boolean; canApprove: boolean }): TikTokPost {
  const brandId = useBrandStore((s) => s.active?.id);
  const account = useTikTokAccount(canApprove ? brandId : null);
  const available = canApprove && account.enabled && account.status === "connected";
  const [platform, setPlatform] = useState<Platform>("instagram");
  const [form, setForm] = useState<TikTokForm>(EMPTY_TIKTOK_FORM);
  const on = available && platform === "tiktok";
  const creator = useTikTokCreator(brandId, on);
  const result = on && creator.data ? tiktokFormResult(form, creator.data, seconds) : null;

  return {
    on,
    options: result?.ok ? result.options : null,
    problem: result && !result.ok ? result.problem : null,
    chooser: available ? <PlatformChoice value={platform} onChange={setPlatform} disabled={disabled} /> : null,
    fields: !on ? null : creator.data ? <TikTokFields id={id} creator={creator.data} value={form} onChange={setForm} disabled={disabled} />
      : creator.isError ? <p className="text-sm text-destructive" role="alert">{(creator.error as Error).message}</p>
      : <p className="text-sm text-muted-foreground">Asking TikTok what this account can post…</p>,
    consent: on ? <TikTokConsent branded={form.brandedContent} /> : null,
  };
}
