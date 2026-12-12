"use client";

import { useState } from "react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { CutPanel } from "@/components/organic/cut-panel";
import type { ReelCutView } from "@/lib/reels/stores/types";

/**
 * The open cut, in a drawer that slides in from the right over the board. Closing (Esc, the overlay, the X) calls
 * `onClose`, and so does sending the cut back with a note. The last cut stays on screen while the drawer slides out, after the address has dropped `?cut=`.
 */
export function CutDrawer({ cut, onClose, onDone }: { cut: ReelCutView | null; onClose: () => void; onDone: () => void | Promise<void> }) {
  const [held, setHeld] = useState<ReelCutView | null>(cut);
  if (cut && cut !== held) setHeld(cut);
  const shown = cut ?? held;
  return (
    <Sheet open={Boolean(cut)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent
        side="right"
        className="w-full gap-4 overflow-y-auto p-6 sm:max-w-none md:w-[60vw] md:min-w-[720px] md:max-w-[1100px]"
      >
        {shown && <CutPanel cut={shown} onDone={onDone} onSentBack={onClose} />}
      </SheetContent>
    </Sheet>
  );
}
