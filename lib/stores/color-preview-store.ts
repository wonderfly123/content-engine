"use client";

import { create } from "zustand";

/** An accent being tried out and not saved yet; `accent` null means Nekter's regular colours. */
interface ColorPreviewState {
  preview: { brandId: string; accent: string | null } | null;
  setPreview: (preview: ColorPreviewState["preview"]) => void;
}

export const useColorPreview = create<ColorPreviewState>()((set) => ({
  preview: null,
  setPreview: (preview) => set({ preview }),
}));
