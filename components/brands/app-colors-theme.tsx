"use client";

import { useLayoutEffect } from "react";
import { accentForeground, accentInUse, isHexColor } from "@/lib/brands/app-colors";
import { useBrandStore } from "@/lib/stores/brand-store";
import { useColorPreview } from "@/lib/stores/color-preview-store";

const VARIABLES = ["--primary", "--primary-foreground", "--ring"] as const;

/**
 * Puts the current brand's accent on the page (primary buttons, focus ring, selected states) and takes
 * it off again when the brand has none or this part of the app is left. Mounted only in the signed-in
 * brand pages, so onboarding, support and the public site keep Nekter's colours.
 */
export function AppColorsTheme() {
  const brand = useBrandStore((s) => s.active);
  const preview = useColorPreview((s) => s.preview);
  const chosen = preview && preview.brandId === brand?.id ? preview.accent : accentInUse(brand?.appColors);
  // The saved brand comes from this browser's storage, so check before it reaches a style.
  const accent = isHexColor(chosen) ? chosen : null;

  useLayoutEffect(() => {
    if (!accent) return;
    const root = document.documentElement.style;
    root.setProperty("--primary", accent);
    root.setProperty("--primary-foreground", accentForeground(accent));
    root.setProperty("--ring", accent);
    return () => VARIABLES.forEach((name) => root.removeProperty(name));
  }, [accent]);

  return null;
}
