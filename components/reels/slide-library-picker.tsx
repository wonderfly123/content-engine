"use client";

import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useBrandStore } from "@/lib/stores/brand-store";

interface LibraryPicture {
  id: string;
  label: string;
  thumbnailUrl: string | null;
}

async function fetchPictures(brandId: string, search: string): Promise<LibraryPicture[]> {
  const query = new URLSearchParams({ brandId, kind: "image", archived: "false", limit: "60", ...(search ? { search } : {}) });
  const res = await fetch(`/api/assets?${query.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error("The library could not be loaded. Try again.");
  return ((await res.json()) as { assets: LibraryPicture[] }).assets;
}

/** Picks one picture from the brand's library (Assets), with a search. The server checks the pick belongs to the brand. */
export function SlideLibraryPicker({ open, title, onClose, onPick }: {
  open: boolean;
  title: string;
  onClose: () => void;
  onPick: (picture: { id: string; url: string | null; label: string }) => void;
}) {
  const brandId = useBrandStore((s) => s.active?.id ?? null);
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const pictures = useQuery({ queryKey: ["assets", "slide-picker", brandId, query], queryFn: () => fetchPictures(brandId!, query), enabled: open && Boolean(brandId) });
  const list = pictures.data ?? [];

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[80vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Pick a picture from the library.</DialogDescription>
        </DialogHeader>
        <Input placeholder="Search the library" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search the library" className="min-h-10" />
        {pictures.isLoading ? (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="aspect-square w-full" />)}</div>
        ) : pictures.isError ? (
          <p className="py-6 text-center text-sm text-destructive" role="alert">{(pictures.error as Error).message}</p>
        ) : list.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{query ? "No pictures match that." : "There are no pictures in the library yet."}</p>
        ) : (
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Library pictures">
            {list.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => onPick({ id: p.id, url: p.thumbnailUrl, label: p.label || "Library picture" })}
                  className="block aspect-square w-full overflow-hidden rounded-md border bg-muted hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`Use ${p.label || "this picture"}`}
                >
                  {p.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full items-center justify-center p-1 text-xs text-muted-foreground">{p.label || "No preview"}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
