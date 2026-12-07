"use client";

import { PLACEMENT_OPTIONS } from "@/lib/reels/placement";

export type Where = "normal" | "reels-only" | "trial-manual" | "story";

/** "Where it goes" in Final review: one choice, and for a Trial Reel how it graduates to everyone. */
export function WhereItGoes({ where, onWhere, autoGraduate, onAuto }: { where: Where; onWhere: (w: Where) => void; autoGraduate: boolean; onAuto: (auto: boolean) => void }) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">Where it goes</legend>
      {PLACEMENT_OPTIONS.map((o) => (
        <div key={o.value} className={`rounded-md border p-2 text-sm ${where === o.value ? "border-foreground" : ""}`}>
          <label className="flex cursor-pointer items-start gap-2">
            <input type="radio" name="where" className="mt-1" checked={where === o.value} onChange={() => onWhere(o.value as Where)} />
            <span className="flex flex-col">
              <span className="font-medium">{o.label}</span>
              <span className="text-xs text-muted-foreground">{o.help}</span>
            </span>
          </label>
          {o.value === "trial-manual" && where === "trial-manual" && (
            <div className="ml-6 mt-1.5 flex flex-col gap-1 text-xs">
              <label className="flex items-center gap-1.5"><input type="radio" name="graduate" checked={!autoGraduate} onChange={() => onAuto(false)} />I move it to everyone myself, in Instagram</label>
              <label className="flex items-center gap-1.5"><input type="radio" name="graduate" checked={autoGraduate} onChange={() => onAuto(true)} />Instagram moves it to everyone when it does well</label>
            </div>
          )}
        </div>
      ))}
    </fieldset>
  );
}
