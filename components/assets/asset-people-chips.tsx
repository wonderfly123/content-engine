"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { X } from "lucide-react";
import { OptionSelect } from "@/components/ui/option-select";
import { Button } from "@/components/ui/button";
import { describeRanges } from "@/lib/assets/people-ranges";
import { PersonAvatar } from "./person-avatar";
import { setAssetPerson, useBrandPeople, type AssetPersonChip } from "./people-types";
import { HoverTip } from "@/components/ui/hover-tip";

interface Props {
  brandId: string;
  assetId: string;
  /** Who is tagged in it now (from GET /api/assets/[id]). */
  initial: AssetPersonChip[];
  /** The face matcher's close matches waiting for a person (from GET /api/assets/[id]). */
  initialSuggested?: AssetPersonChip[];
}

/** "on screen 0:04 to 0:11, 0:20 to 0:31 +2 more" for a video the matcher looked at; nothing otherwise. */
function OnScreen({ person }: { person: AssetPersonChip }) {
  const text = describeRanges(person.ranges, 2);
  return text ? <span className="text-xs text-muted-foreground tabular-nums">{text}</span> : null;
}

/**
 * The people tagged in one asset, as chips: add one of the brand's people, or take one off. Tags the face matcher made
 * say "auto"; its close matches are a separate row to confirm or answer "Not them" (which keeps them off for good).
 */
export function AssetPeopleChips({ brandId, assetId, initial, initialSuggested = [] }: Props) {
  const queryClient = useQueryClient();
  const people = useBrandPeople(brandId);
  const [tagged, setTagged] = useState<AssetPersonChip[]>(initial);
  const [suggested, setSuggested] = useState<AssetPersonChip[]>(initialSuggested);
  const [busy, setBusy] = useState(false);

  async function change(personId: string, on: boolean) {
    setBusy(true);
    try {
      const now = await setAssetPerson(assetId, personId, on);
      setTagged(now.people);
      setSuggested(now.suggested);
      // Counts on the People page and the library's People filter change with it.
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const untagged = (people.data ?? []).filter((p) => !tagged.some((t) => t.id === p.id));
  return (
    <section aria-labelledby="asset-people-title" className="space-y-2">
      <h3 id="asset-people-title" className="text-sm font-medium">
        People
      </h3>
      {tagged.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {tagged.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="flex items-center gap-1.5 rounded-full border bg-muted/40 py-0.5 pl-0.5 pr-1 text-sm">
                <PersonAvatar name={p.name} photoUrl={p.photoUrl} className="size-6 text-[10px]" />
                <Link href={`/assets?person=${p.id}`} className="hover:underline">
                  {p.name}
                </Link>
                {p.source === "auto" && (
                  <HoverTip content={"Found by face matching. Remove it if it is not them."}><span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    auto
                  </span></HoverTip>
                )}
                <button type="button" disabled={busy} onClick={() => void change(p.id, false)} aria-label={`Remove ${p.name} from this asset`} className="rounded-full p-0.5 hover:bg-background disabled:opacity-50">
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </span>
              <OnScreen person={p} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Nobody tagged yet.</p>
      )}
      {suggested.length > 0 && (
        <div className="space-y-1.5 rounded-md border border-dashed p-2" aria-label="Possible matches">
          <p className="text-xs text-muted-foreground">Might be in this clip</p>
          <ul className="flex flex-col gap-1.5">
            {suggested.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                <PersonAvatar name={p.name} photoUrl={p.photoUrl} className="size-6 text-[10px] opacity-70" />
                <span>{p.name}</span>
                <OnScreen person={p} />
                <span className="ml-auto flex gap-1">
                  <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void change(p.id, true)} aria-label={`Confirm ${p.name} is in this asset`}>
                    Confirm
                  </Button>
                  <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void change(p.id, false)} aria-label={`${p.name} is not in this asset`}>
                    Not them
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {people.data && people.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <Link href="/assets/people" className="underline-offset-2 hover:underline">
            Add people
          </Link>{" "}
          who appear in this brand&apos;s footage to tag them here.
        </p>
      ) : (
        untagged.length > 0 && (
          <OptionSelect
            ariaLabel="Tag a person"
            size="sm"
            value=""
            placeholder="Tag a person"
            disabled={busy}
            onChange={(id) => id && void change(id, true)}
            options={untagged.map((p) => ({ value: p.id, label: p.name }))}
            className="w-48"
          />
        )
      )}
    </section>
  );
}
