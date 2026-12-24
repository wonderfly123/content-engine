"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useBrandStore } from "@/lib/stores/brand-store";
import { showsAnotherBrand } from "./tabs";

/**
 * Keeps Settings on the brand chosen in the sidebar switcher. That choice lives in the browser, so
 * the server page can't see it; when it differs from the brand the page rendered, reload with
 * ?brandId= (which the page checks against the caller's own brands).
 */
export function SettingsBrandSync({ renderedBrandId }: { renderedBrandId: string | null }) {
  const active = useBrandStore((s) => s.active);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  useEffect(() => {
    if (!active || !showsAnotherBrand(active.id, renderedBrandId)) return;
    const next = new URLSearchParams(params.toString());
    next.set("brandId", active.id);
    router.replace(`${pathname}?${next.toString()}`);
  }, [active, renderedBrandId, params, pathname, router]);

  return null;
}

/**
 * The brand tabs, shown only while the brand they were rendered for is the switcher's, so another brand's
 * form is never on screen to be saved. The page keys this by brand id: forms keep their own state, and
 * without the key a brand change would leave the old brand's values under the new brand's save.
 */
export function SettingsBrandContent({ renderedBrandId, children }: { renderedBrandId: string; children: ReactNode }) {
  const activeId = useBrandStore((s) => s.active?.id);
  return showsAnotherBrand(activeId, renderedBrandId) ? null : children;
}
