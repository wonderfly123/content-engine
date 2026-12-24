"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { accentInUse } from "@/lib/brands/app-colors";
import { useBrandStore, useIsBrandAdmin, type Brand } from "@/lib/stores/brand-store";
import { useColorPreview } from "@/lib/stores/color-preview-store";
import { useWelcomeStore } from "@/lib/stores/welcome-store";
import { appColorsRequest, applyToBrandList } from "./app-colors-api";
import { AppColorsPicker } from "./app-colors-picker";

/**
 * The first visit after onboarding found a brand's colours: keep them, adjust them, or use Nekter's.
 * Only for people who may change brand settings, and only once the welcome is out of the way.
 */
export function AppColorsDialog() {
  const brand = useBrandStore((s) => s.active);
  const canEdit = useIsBrandAdmin(brand?.id);
  // Wait for the fresh list: the brand saved in this browser may still say "suggested" after it was answered elsewhere.
  const loaded = useBrandStore((s) => s.loaded);
  const welcomeSettled = useWelcomeStore((s) => s.settled);
  // Brands answered on this visit, so a failed save does not reopen the pop-up straight away.
  const [answered, setAnswered] = useState<string[]>([]);
  const due = loaded && brand && canEdit && welcomeSettled && brand.appColors?.status === "suggested" && !answered.includes(brand.id);
  if (!due) return null;
  return <Suggestion key={brand.id} brand={brand} onAnswered={() => setAnswered((list) => [...list, brand.id])} />;
}

function Suggestion({ brand, onAnswered }: { brand: Brand; onAnswered: () => void }) {
  const qc = useQueryClient();
  const setPreview = useColorPreview((s) => s.setPreview);
  const [accent, setAccent] = useState(() => accentInUse(brand.appColors));

  const save = useMutation({
    mutationFn: (choice: { status: "kept"; accent: string } | { status: "off" }) => appColorsRequest(brand.id, { method: "PATCH", body: choice }),
  });

  const answer = (choice: { status: "kept"; accent: string } | { status: "off" } | null) => {
    onAnswered();
    if (!choice) return setPreview(null);
    setPreview({ brandId: brand.id, accent: choice.status === "kept" ? choice.accent : null });
    // Not the mutate() callbacks: the pop-up is gone before the answer comes back.
    save.mutateAsync(choice).then(
      (saved) => applyToBrandList(qc, brand.id, saved.appColors).finally(() => setPreview(null)),
      (e: Error) => {
        setPreview(null);
        toast.error(e.message);
      },
    );
  };
  const keep = () => answer(accent ? { status: "kept", accent } : null);

  return (
    // Closing it any other way counts as keeping them.
    <Dialog open onOpenChange={(open) => !open && keep()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>We noticed these are your colors</DialogTitle>
          <DialogDescription>
            We found them on your website and switched them on for {brand.name}. The rest of Nekter stays white.
          </DialogDescription>
        </DialogHeader>
        <AppColorsPicker
          found={brand.appColors?.found ?? []}
          value={accent}
          onChange={(next) => {
            setAccent(next);
            setPreview({ brandId: brand.id, accent: next });
          }}
        />
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => answer({ status: "off" })}>Use Nekter&apos;s colors</Button>
          <Button type="button" onClick={keep}>Keep these colors</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
