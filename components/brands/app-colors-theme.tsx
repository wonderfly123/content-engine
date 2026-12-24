"use client";

import { useLayoutEffect } from "react";
import { accentForeground, accentInUse, brandInk, brandRing, brandTint, isHexColor } from "@/lib/brands/app-colors";
import { useBrandStore } from "@/lib/stores/brand-store";
import { useColorPreview } from "@/lib/stores/color-preview-store";

/**
 * Puts the current brand's accent on the page (primary buttons, focus ring, selected states, the line
 * along the top) and takes it off again when the brand has none or this part of the app is left. Mounted only in the signed-in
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
    const page = document.documentElement;
    // The -light and -dark pairs are picked between in app/globals.css, so switching theme needs nothing here.
    const variables: Record<string, string> = {
      "--primary": accent,
      "--primary-foreground": accentForeground(accent),
      "--ring-light": brandRing(accent, "light"),
      "--ring-dark": brandRing(accent, "dark"),
      "--brand-ink-light": brandInk(accent, "light"),
      "--brand-ink-dark": brandInk(accent, "dark"),
      "--brand-tint-light": brandTint(accent, "light"),
      "--brand-tint-dark": brandTint(accent, "dark"),
    };
    for (const [name, value] of Object.entries(variables)) page.style.setProperty(name, value);
    // Turns on the `branded:` classes.
    page.setAttribute("data-branded", "");
    return () => {
      for (const name of Object.keys(variables)) page.style.removeProperty(name);
      page.removeAttribute("data-branded");
    };
  }, [accent]);

  // Always rendered and shown by CSS, so the server and the browser's saved brand never disagree.
  return <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-50 hidden h-0.5 bg-primary branded:block" />;
}
