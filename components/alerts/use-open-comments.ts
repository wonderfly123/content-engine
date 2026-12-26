"use client";

import { useBrandStore } from "@/lib/stores/brand-store";

/** Comments shows the active brand, so a comments alert makes its brand the active one on the way there. */
export function useOpenComments(): (brandId: string | null) => void {
  const brands = useBrandStore((s) => s.brands);
  const setActive = useBrandStore((s) => s.setActive);
  return (brandId) => {
    const brand = brands.find((b) => b.id === brandId);
    if (brand) setActive(brand);
  };
}
