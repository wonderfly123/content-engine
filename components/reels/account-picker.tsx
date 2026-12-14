"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { CollabSuggestion } from "@/lib/publishing/collab-suggestions";
import { cleanUsername, isUsername, splitCollaborators } from "@/lib/publishing/collaborators";
import type { CollabAccount } from "./use-collab";
import { HoverTip } from "@/components/ui/hover-tip";

const followersText = (n: number | null): string | null => (n == null ? null : `${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n)} followers`);

function Avatar({ account }: { account: Pick<CollabAccount, "handle" | "pictureUrl"> }) {
  // eslint-disable-next-line @next/next/no-img-element
  if (account.pictureUrl) return <img src={account.pictureUrl} alt="" className="size-8 shrink-0 rounded-full bg-muted object-cover" referrerPolicy="no-referrer" />;
  return <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium uppercase text-muted-foreground">{account.handle.slice(0, 1)}</span>;
}

/** A row in the list under the box: tap to add. */
function Row({ account, hint, onPick }: { account: CollabAccount; hint?: string; onPick: () => void }) {
  const sub = [account.displayName, followersText(account.followers), hint].filter(Boolean).join(" · ");
  return (
    <li>
      <button type="button" onClick={onPick} className="flex min-h-11 w-full items-center gap-3 px-3 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
        <Avatar account={account} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">@{account.handle}</span>
          {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
        </span>
      </button>
    </li>
  );
}

type Lookup = { handle: string; state: "loading" } | { handle: string; state: "found"; account: CollabAccount } | { handle: string; state: "missing" };

export interface AccountPickerProps {
  id: string;
  /** The cut's id: the server finds its brand from it, so only that brand's accounts are searched. */
  cutRef: string;
  names: string[];
  onChange: (names: string[]) => void;
  suggestions: CollabSuggestion[];
}

interface PickerText {
  label: string;
  /** How many accounts the field takes. */
  max: number;
  /** Said when one more would pass `max`. */
  tooMany: string;
  /** The short line under the field. */
  help?: string;
  /** Accessible name of the chip list. */
  listLabel: string;
  /**
   * Marks a chip "not checked" when it was added without a preview (not saved, and Instagram's lookup could not find it:
   * usually a personal account). Only for chips added in this visit; the saved list is not looked up again.
   */
  markUnchecked?: boolean;
}

/**
 * Instagram accounts as chips, the shared field behind "Collab with" and "Tag people" in Final review and the Plan
 * panel. Type to search the brand's saved accounts, look up one that is not saved yet, or tap a suggestion.
 */
export function AccountPicker({ id, cutRef, names, onChange, suggestions, label, max, tooMany, help, listLabel, markUnchecked = false }: AccountPickerProps & PickerText) {
  const [unchecked, setUnchecked] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [term, setTerm] = useState("");
  const full = names.length >= max;

  // The search waits a moment after the last key.
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim().replace(/^@+/, "")), 200);
    return () => clearTimeout(t);
  }, [text]);
  const accounts = useQuery({
    queryKey: ["collab", "accounts", cutRef, term],
    enabled: open && !full,
    staleTime: 30_000,
    queryFn: async (): Promise<CollabAccount[]> => {
      const res = await fetch(`/api/reels/collab/accounts?ref=${encodeURIComponent(cutRef)}&q=${encodeURIComponent(term)}`);
      if (!res.ok) return [];
      return ((await res.json()) as { accounts?: CollabAccount[] }).accounts ?? [];
    },
  });

  function add(raw: string[], checked = true): void {
    let next = [...names];
    for (const item of raw) {
      const handle = cleanUsername(item);
      if (!handle || next.includes(handle)) continue;
      if (!isUsername(handle)) return void setProblem(`"${item.trim()}" is not an Instagram username. Use letters, numbers, periods and underscores, up to 30, with no period at the start or end.`);
      if (next.length >= max) return void setProblem(tooMany);
      next = [...next, handle];
    }
    setProblem(null);
    setText("");
    setLookup(null);
    if (next.length === names.length) return;
    if (markUnchecked) {
      const added = next.filter((n) => !names.includes(n));
      setUnchecked((u) => (checked ? u.filter((n) => !added.includes(n)) : [...new Set([...u, ...added])]));
    }
    onChange(next);
  }

  async function lookUp(handle: string): Promise<void> {
    setLookup({ handle, state: "loading" });
    try {
      const res = await fetch("/api/reels/collab/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ref: cutRef, handle }) });
      const body = res.ok ? ((await res.json()) as { found?: boolean; account?: CollabAccount }) : null;
      setLookup(body?.found && body.account ? { handle, state: "found", account: body.account } : { handle, state: "missing" });
    } catch {
      setLookup({ handle, state: "missing" });
    }
  }

  /** Typed names: checked when they are saved accounts, suggestions or found by the lookup; otherwise not checked. */
  function addTyped(raw: string[]): void {
    const known = (h: string) => (accounts.data ?? []).some((a) => a.handle === h) || (lookup?.state === "found" && lookup.handle === h) || suggestions.some((s) => s.handle === h);
    add(raw, raw.map(cleanUsername).every(known));
  }

  const typed = cleanUsername(text);
  const typedValid = typed !== "" && isUsername(typed);
  const saved = accounts.data ?? [];
  const showLookup = typedValid && !names.includes(typed) && !saved.some((a) => a.handle === typed);
  const shown = saved.filter((a) => !names.includes(a.handle));
  const loose = suggestions.filter((s) => !names.includes(s.handle));

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</label>
      {names.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={listLabel}>
          {names.map((n) => (
            <li key={n} className="flex min-h-10 items-center gap-1 rounded-full border bg-muted/50 pl-3 pr-1 text-sm">
              <span>@{n}</span>
              {unchecked.includes(n) && <HoverTip content={"Instagram's lookup couldn't find it. It may be a personal account; it must be public to be tagged."}><span className="text-xs text-muted-foreground">not checked</span></HoverTip>}
              <button type="button" aria-label={`Remove @${n}`} onClick={() => { setProblem(null); onChange(names.filter((x) => x !== n)); }} className="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!full && (
        <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
          <Input
            id={id}
            value={text}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              const v = e.target.value;
              setProblem(null);
              setLookup(null);
              if (/[\s,;]/.test(v)) addTyped(splitCollaborators(v));
              else setText(v);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                if (text.trim()) addTyped(splitCollaborators(text));
              } else if (e.key === "Backspace" && !text && names.length > 0) {
                onChange(names.slice(0, -1));
              } else if (e.key === "Escape") setOpen(false);
            }}
            placeholder={names.length === 0 ? "Search or type @username" : "Add another"}
            className="min-h-10"
            aria-invalid={problem ? true : undefined}
            aria-expanded={open}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
          />
          {open && (shown.length > 0 || showLookup) && (
            // mousedown is held back so tapping a row does not blur the box before the tap lands.
            <ul onMouseDown={(e) => e.preventDefault()} className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-md border bg-popover py-1 shadow-md">
              {shown.map((a) => <Row key={a.handle} account={a} onPick={() => add([a.handle])} />)}
              {showLookup && (lookup?.handle === typed && lookup.state === "found" ? (
                <Row account={lookup.account} hint="Found on Instagram" onPick={() => add([typed])} />
              ) : lookup?.handle === typed && lookup.state === "missing" ? (
                <li>
                  <button type="button" onClick={() => add([typed], false)} className="flex min-h-11 w-full flex-col items-start justify-center px-3 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
                    <span className="text-sm font-medium">Add @{typed}</span>
                    <span className="text-xs text-muted-foreground">No preview. It may be a personal account.</span>
                  </button>
                </li>
              ) : (
                <li>
                  <button type="button" disabled={lookup?.handle === typed} onClick={() => void lookUp(typed)} className="flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
                    {lookup?.handle === typed && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    {lookup?.handle === typed ? `Looking up @${typed}…` : `Look up @${typed}`}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
      {!full && loose.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Suggested</span>
          <ul className="flex flex-wrap gap-2">
            {loose.map((s) => (
              <li key={s.handle}>
                <button type="button" onClick={() => add([s.handle])} className="flex min-h-10 flex-col items-start justify-center rounded-md border px-3 py-1 text-left text-sm hover:bg-accent">
                  <span className="font-medium">@{s.handle}</span>
                  <span className="text-xs text-muted-foreground">{s.reason}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {(full || help) && (
        <p className="text-xs text-muted-foreground">
          {full ? `${max} of ${max} added. Remove one to add another. ` : ""}
          {help}
        </p>
      )}
    </div>
  );
}
