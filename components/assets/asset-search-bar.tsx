"use client";

import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";

/** Search over title, description, event and tags, and by meaning (the server adds similar results). Typing is sent to the URL after a short pause. */
export function AssetSearchBar({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const last = useRef(value);

  // The URL changed from elsewhere (Clear all, back button): follow it.
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setDraft(value);
    }
  }, [value]);

  useEffect(() => {
    if (draft.trim() === last.current) return;
    const t = setTimeout(() => {
      last.current = draft.trim();
      onChange(draft.trim());
    }, 350);
    return () => clearTimeout(t);
  }, [draft, onChange]);

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
      <Input
        type="search"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            last.current = draft.trim();
            onChange(draft.trim());
          }
        }}
        placeholder="Search by title, event, tag or what it shows"
        aria-label="Search assets"
        className="pl-9 pr-9"
      />
      {draft && (
        <button type="button" aria-label="Clear search" onClick={() => setDraft("")} className="absolute right-2 top-2 rounded p-0.5 text-muted-foreground hover:text-foreground">
          <X className="h-4 w-4" aria-hidden />
        </button>
      )}
    </div>
  );
}
