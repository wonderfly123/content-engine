"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { HOUSE_PALETTE, DEFAULT_TEXT_COLOR } from "@/lib/reels/text-style";

interface Loaded {
  /** A palette name, or null: the house yellow. */
  color: string | null;
  canEdit: boolean;
}

async function request(brandId: string, color?: string | null): Promise<Loaded> {
  const url = `/api/brands/${encodeURIComponent(brandId)}/text-color`;
  const res = await fetch(url, color === undefined ? { cache: "no-store" } : { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ color }) });
  const json = (await res.json().catch(() => ({}))) as Partial<Loaded> & { error?: string };
  if (!res.ok || json.color === undefined) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json as Loaded;
}

/** Settings > Editor style: the colour opening text and captions start with when nobody picked one. */
export function TextColorSetting({ brandId }: { brandId: string }) {
  const qc = useQueryClient();
  const key = ["brand-text-color", brandId];
  const { data, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => request(brandId) });
  const save = useMutation({
    mutationFn: (color: string | null) => request(brandId, color),
    onSuccess: (loaded) => {
      qc.setQueryData(key, loaded);
      toast.success("Saved");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const current = data?.color ?? DEFAULT_TEXT_COLOR;

  return (
    <Card>
      <CardContent className="flex flex-col gap-2 p-4">
        <p className="text-sm font-medium">Text colour</p>
        <p className="text-sm text-muted-foreground">The colour opening text and captions start with. A colour picked on a video still wins.</p>
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {isError && <p className="text-sm text-muted-foreground">Couldn&apos;t load this setting.</p>}
        {data && (
          <div className="flex flex-wrap items-center gap-2">
            {HOUSE_PALETTE.colors.map((c) => (
              <Button
                key={c.name}
                size="sm"
                variant={current === c.name ? "default" : "outline"}
                disabled={!data.canEdit || save.isPending}
                onClick={() => save.mutate(c.name === DEFAULT_TEXT_COLOR ? null : c.name)}
                aria-pressed={current === c.name}
              >
                <span className="mr-2 inline-block h-3 w-3 rounded-full border" style={{ backgroundColor: c.hex }} />
                {c.label}
              </Button>
            ))}
            {!data.canEdit && <span className="text-sm text-muted-foreground">Only an organization admin can change this.</span>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
