"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { claudePlanPrompt } from "@/lib/reels/plan-prompt";

/**
 * "Prefer to have Claude plan?": opens a dialog with a ready prompt (brand name filled in) and a button that copies
 * it, for pasting into Claude with the Nekter connector on. Claude asks about cadence and theme before laying it out.
 */
export function ClaudePlanPrompt({ brandName }: { brandName: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const text = claudePlanPrompt(brandName);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Prompt copied");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it by hand.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setCopied(false); }}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="cursor-pointer">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Prefer to have Claude plan?
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Have Claude plan it</DialogTitle>
          <DialogDescription>Copy this prompt into Claude with the Nekter connector on. Claude asks how often and what order, then lays out the plan here; nothing is scheduled until you press Schedule all.</DialogDescription>
        </DialogHeader>
        <div aria-label="Prompt for Claude" className="select-text whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-sm leading-relaxed">{text}</div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>Close</Button>
          <Button type="button" onClick={() => void copy()} className="cursor-pointer">
            {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
            {copied ? "Copied" : "Copy prompt"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
