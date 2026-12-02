"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

/** The person's pick (heart) of an asset: flips at once, asks the server, flips back if it fails. */
export function usePick(asset: { id: string; pickedAt?: string | null }): [boolean, () => void] {
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState(Boolean(asset.pickedAt));
  useEffect(() => setPicked(Boolean(asset.pickedAt)), [asset.pickedAt]);

  function toggle() {
    const next = !picked;
    setPicked(next);
    fetch(`/api/assets/${asset.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ picked: next }) })
      .then((r) => {
        if (!r.ok) throw new Error();
        // Only the sidebar's counts change; the grid keeps its place.
        void queryClient.invalidateQueries({ queryKey: ["assets", "facets"] });
      })
      .catch(() => {
        setPicked(!next);
        toast.error("Could not save the pick");
      });
  }
  return [picked, toggle];
}
