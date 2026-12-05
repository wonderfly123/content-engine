"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { atLeast, type OrganizationRole } from "@/lib/auth/roles";

export interface Brand {
  id: string;
  name: string;
  slug: string;
  /** Chats on for this brand. Missing (an older saved brand) counts as on; the server enforces it either way. */
  chatsEnabled?: boolean;
  /** The caller's role in this brand's workspace. Only hides controls; the server enforces it either way. */
  role?: OrganizationRole;
}

/** Whether Chats is on for a brand (null while none is chosen: on, so nothing flickers away). */
export const brandHasChats = (brand: Brand | null | undefined): boolean => brand?.chatsEnabled !== false;

/** Chats on or off for the active brand, for hiding every way in. */
export const useChatsEnabled = (): boolean => useBrandStore((s) => brandHasChats(s.active));

/** Chats on or off for one brand by id (a brand not in the list counts as on; the server enforces it either way). */
export const useChatsEnabledFor = (brandId: string | null | undefined): boolean =>
  useBrandStore((s) => brandHasChats(s.brands.find((b) => b.id === brandId) ?? (s.active?.id === brandId ? s.active : null)));

/** Whether the caller is a brand admin or above for this brand (permanent delete and other brand admin controls are hidden otherwise; the server enforces them). */
export const useIsBrandAdmin = (brandId: string | null | undefined): boolean =>
  useBrandStore((s) => {
    const role = (s.brands.find((b) => b.id === brandId) ?? (s.active?.id === brandId ? s.active : null))?.role;
    return role !== undefined && atLeast(role, "brand_admin");
  });

/** Whether the caller is an organization admin of their own organization: adding brands and Team are theirs. */
export const useIsOrganizationAdmin = (): boolean => useBrandStore((s) => s.workspaceRole === "organization_admin");

interface BrandState {
  active: Brand | null;
  brands: Brand[];
  /** The caller's role in their own (home) workspace; null until the list loads. Not saved. */
  workspaceRole: OrganizationRole | null;
  /** True once the brand list has come back (or failed), so pages can tell "still loading" from "no brand". Not saved. */
  loaded: boolean;
  setActive: (brand: Brand | null) => void;
  setBrands: (brands: Brand[], workspaceRole?: OrganizationRole | null) => void;
  markLoaded: () => void;
}

/** Brand opened by default when nothing is selected yet. */
export const DEFAULT_BRAND_SLUG = "personal";

export const useBrandStore = create<BrandState>()(
  persist(
    (set) => ({
      // No brand until the caller's real list loads (see BrandSwitcher).
      active: null,
      brands: [],
      workspaceRole: null,
      loaded: false,
      setActive: (active) => set({ active }),
      setBrands: (brands, workspaceRole = null) => set({ brands, workspaceRole, loaded: true }),
      markLoaded: () => set({ loaded: true }),
    }),
    {
      name: "ce.brand",
      // v2: Personal became the default brand; drop any previously remembered choice once.
      version: 2,
      migrate: () => ({ active: null }),
      partialize: (s) => ({ active: s.active }),
    },
  ),
);
