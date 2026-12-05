"use client";

import type { SupportUser } from "@/app/api/support/users/route";
import { FLAG_VALUES, type Flag } from "@/lib/auth/access";

const LABEL: Record<Flag, string> = {
  local_reels: "Local reels (jobs on this computer)",
  skip_onboarding: "Skip onboarding",
  advanced_style: "Advanced editor style",
};

/** Three switches on one person: the product behaviours that used to ride on the platform role. */
export function FlagsEditor({ u, busy, onFlags }: { u: SupportUser; busy: boolean; onFlags: (flags: Flag[]) => void }) {
  return (
    <fieldset className="flex w-full flex-wrap gap-x-4 gap-y-1 text-sm" disabled={busy}>
      <legend className="sr-only">Switches for {u.email}</legend>
      {FLAG_VALUES.map((f) => (
        <label key={f} className="flex items-center gap-1.5 text-muted-foreground">
          <input
            type="checkbox"
            checked={u.flags.includes(f)}
            onChange={(e) => onFlags(e.target.checked ? [...u.flags, f] : u.flags.filter((x) => x !== f))}
          />
          {LABEL[f]}
        </label>
      ))}
    </fieldset>
  );
}
