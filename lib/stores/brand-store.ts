"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { AppColors } from "@/lib/brands/app-colors";
import { can, type UiAction } from "@/lib/auth/can";
import { atLeast, type OrganizationRole } from "@/lib/auth/roles";

export interface Brand {
  id: string;
  name: string;
  slug: string;
  /** Chats on for this brand. Missing (an older saved brand) counts as on; the server enforces it either way. */
  chatsEnabled?: boolean;
  /** Comment replies on for this brand: the Comments section exists only then. */
  commentRepliesEnabled?: boolean;
  /** The brand's own accent colours in the app; absent or null = Nekter's regular colours. */
  appColors?: AppColors | null;
  /** The caller's role in this brand's organization. Only hides controls; the server enforces it either way. */
  role?: OrganizationRole;
}

/** Whether Chats is on for a brand (null while none is chosen: on, so nothing flickers away). */
export const brandHasChats = (brand: Brand | null | undefined): boolean => brand?.chatsEnabled === true;

/** Chats on or off for the active brand, for hiding every way in. */
export const useChatsEnabled = (): boolean => useBrandStore((s) => brandHasChats(s.active));

/** Chats on or off for one brand by id (a brand not in the list counts as on; the server enforces it either way). */
export const useChatsEnabledFor = (brandId: string | null | undefined): boolean =>
  useBrandStore((s) => brandHasChats(s.brands.find((b) => b.id === brandId) ?? (s.active?.id === brandId ? s.active : null)));

/** Whether the brand has the Comments section. */
export const brandHasComments = (brand: Brand | null | undefined): boolean => brand?.commentRepliesEnabled === true;

/** Whether the caller is a brand admin or above for this brand (permanent delete and other brand admin controls are hidden otherwise; the server enforces them). */
export const useIsBrandAdmin = (brandId: string | null | undefined): boolean =>
  useBrandStore((s) => {
    const role = (s.brands.find((b) => b.id === brandId) ?? (s.active?.id === brandId ? s.active : null))?.role;
    return role !== undefined && atLeast(role, "brand_admin");
  });

/** The caller's role for one brand (the active brand when none is named); undefined while it is not known. */
export function roleIn(state: { active: Brand | null; brands: Brand[] }, brandId?: string | null): OrganizationRole | undefined {
  const id = brandId ?? state.active?.id;
  return (state.brands.find((b) => b.id === id) ?? (state.active?.id === id ? state.active : null))?.role;
}

/** Whether the caller may do an action for a brand (see lib/auth/can.ts). */
export const canIn = (state: { active: Brand | null; brands: Brand[] }, action: UiAction, brandId?: string | null): boolean => can(roleIn(state, brandId), action);

/** The caller's role for the active brand, or for `brandId` when given. */
export const useRole = (brandId?: string | null): OrganizationRole | undefined => useBrandStore((s) => roleIn(s, brandId));

/**
 * Whether to show a control: `useCan("edit")` for upload, edit, delete and notes (hidden for a Viewer),
 * `useCan("approve")` for approve, schedule, unschedule and post (hidden for an Editor and a Viewer).
 * Only hides controls; the server enforces it either way.
 */
export const useCan = (action: UiAction, brandId?: string | null): boolean => useBrandStore((s) => canIn(s, action, brandId));

/** Whether the caller is an organization admin of their own organization: adding brands and Team are theirs. */
export const useIsOrganizationAdmin = (): boolean => useBrandStore((s) => s.workspaceRole === "organization_admin");

interface BrandState {
  active: Brand | null;
  brands: Brand[];
  /** The caller's role in their own (home) organization; null until the list loads. Not saved. */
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
