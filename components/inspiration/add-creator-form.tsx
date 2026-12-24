"use client";

import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseHandleInput } from "@/lib/inspiration/handle";
import { addCreator, inspirationKey } from "./use-inspiration";

/** Adds a creator by username or profile link. */
export function AddCreatorForm({ brandId }: { brandId: string }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const handle = parseHandleInput(value);
    if (!handle) return void toast.error("Enter an Instagram username or a link to a profile.");
    setBusy(true);
    try {
      await addCreator(brandId, handle);
      await queryClient.invalidateQueries({ queryKey: inspirationKey(brandId) });
      toast.success(`Added @${handle}`);
      setValue("");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex w-full gap-2 sm:w-auto">
      <Input value={value} onChange={(e) => setValue(e.target.value)} disabled={busy} placeholder="@handle or profile link" aria-label="Instagram username or profile link" maxLength={300} className="sm:w-64" />
      <Button type="submit" disabled={busy || !value.trim()}>
        {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <UserPlus className="mr-1.5 h-4 w-4" aria-hidden />}
        Add creator
      </Button>
    </form>
  );
}
