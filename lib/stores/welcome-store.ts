"use client";

import { create } from "zustand";

/** Whether the one-time welcome dialog is out of the way (seen, not due, or just closed), so another pop-up may open. */
interface WelcomeState {
  settled: boolean;
  setSettled: (settled: boolean) => void;
}

export const useWelcomeStore = create<WelcomeState>()((set) => ({
  settled: false,
  setSettled: (settled) => set({ settled }),
}));
