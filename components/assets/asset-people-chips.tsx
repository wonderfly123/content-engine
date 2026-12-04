"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { X } from "lucide-react";
import { OptionSelect } from "@/components/ui/option-select";
import { PersonAvatar } from "./person-avatar";
import { setAssetPerson, useBrandPeople, type AssetPersonChip } from "./people-types";

interface Props {
  brandId: string;
  assetId: string;
  /** Who is tagged in it now (from GET /api/assets/[id]). */
  initial: AssetPersonChip[];
}

/** The people tagged in one asset, as chips: add one of the brand's people, or take one off. */
export function AssetPeopleChips({ brandId, assetId, initial }: Props) {
  const queryClient = useQueryClient();
  const people = useBrandPeople(brandId);
  const [tagged, setTagged] = useState<AssetPersonChip[]>(initial);
  const [busy, setBusy] = useState(false);

  async function change(personId: string, on: boolean) {
    setBusy(true);
    try {
      setTagged(await setAssetPerson(assetId, personId, on));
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
        <ul className="flex flex-wrap gap-1.5">
          {tagged.map((p) => (
            <li key={p.id} className="flex items-center gap-1.5 rounded-full border bg-muted/40 py-0.5 pl-0.5 pr-1 text-sm">
              <PersonAvatar name={p.name} photoUrl={p.photoUrl} className="size-6 text-[10px]" />
              <Link href={`/assets?person=${p.id}`} className="hover:underline">
                {p.name}
              </Link>
              <button type="button" disabled={busy} onClick={() => void change(p.id, false)} aria-label={`Remove ${p.name} from this asset`} className="rounded-full p-0.5 hover:bg-background disabled:opacity-50">
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Nobody tagged yet.</p>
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
