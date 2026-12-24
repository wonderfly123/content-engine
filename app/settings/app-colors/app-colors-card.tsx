"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { appColorsRequest, applyToBrandList, type AppColorsAction, type AppColorsResponse } from "@/components/brands/app-colors-api";
import { AppColorsPicker } from "@/components/brands/app-colors-picker";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { accentInUse } from "@/lib/brands/app-colors";
import { useColorPreview } from "@/lib/stores/color-preview-store";

/** Settings > Persona & Voice: the brand's accent colour in the app (not in videos). */
export function AppColorsCard({ brandId, brandName }: { brandId: string; brandName: string }) {
  const qc = useQueryClient();
  const key = ["brand-app-colors", brandId];
  const { data, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => appColorsRequest(brandId) });
  const setPreview = useColorPreview((s) => s.setPreview);
  // An accent picked here and not saved yet.
  const [draft, setDraft] = useState<string | null>(null);
  const [nothingFound, setNothingFound] = useState(false);
  useEffect(() => () => setPreview(null), [setPreview]);

  const saved = accentInUse(data?.appColors);
  const save = useMutation({
    mutationFn: (action: AppColorsAction) => appColorsRequest(brandId, action),
    onSuccess: (next: AppColorsResponse) => {
      qc.setQueryData(key, next);
      void applyToBrandList(qc, brandId, next.appColors).finally(() => setPreview(null));
      setDraft(null);
      const none = next.found !== undefined && next.found.length === 0;
      setNothingFound(none);
      if (!none) toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const locked = !data?.canEdit || save.isPending;

  return (
    <Card>
      <CardHeader>
        <CardTitle>App colors</CardTitle>
        <CardDescription>The accent for buttons and selections when you work on {brandName}. It does not change your videos.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {isError && <p className="text-sm text-muted-foreground">Couldn&apos;t load this setting.</p>}
        {data && (
          <>
            {!saved && !draft && <p className="text-sm text-muted-foreground">Using Nekter&apos;s regular colors.</p>}
            <AppColorsPicker
              found={data.appColors?.found ?? []}
              value={draft ?? saved}
              disabled={locked}
              onChange={(next) => {
                setDraft(next);
                setPreview({ brandId, accent: next });
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={locked || !draft || draft === saved} onClick={() => draft && save.mutate({ method: "PATCH", body: { status: "kept", accent: draft } })}>
                Save color
              </Button>
              <Button size="sm" variant="outline" disabled={locked || (!saved && !draft)} onClick={() => save.mutate({ method: "PATCH", body: { status: "off" } })}>
                Use Nekter&apos;s colors
              </Button>
              <Button size="sm" variant="outline" disabled={locked || !data.hasWebsite} onClick={() => save.mutate({ method: "POST" })}>
                {save.isPending && save.variables?.method === "POST" ? "Looking…" : "Get colors from my website"}
              </Button>
            </div>
            {!data.hasWebsite && <p className="text-sm text-muted-foreground">Add your website to this brand to get colors from it.</p>}
            {nothingFound && <p className="text-sm text-muted-foreground">We couldn&apos;t find colors on your website.</p>}
            {!data.canEdit && <p className="text-sm text-muted-foreground">Only a brand admin can change this.</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
