"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { startMetaSignIn, type MetaSignIn } from "@/lib/connections/meta-connect";

interface MetaPageChoicesProps {
  pages: { id: string; name: string }[];
  signIn: Omit<MetaSignIn, "pageId">;
}

/** One button per Page; picking one goes through Facebook again with that Page. */
export function MetaPageChoices({ pages, signIn }: MetaPageChoicesProps) {
  const [picked, setPicked] = useState<string | null>(null);

  return (
    <ul className="space-y-2">
      {pages.map((page) => (
        <li key={page.id}>
          <Button
            variant="outline"
            className="h-auto w-full justify-between whitespace-normal py-2 text-left"
            disabled={picked !== null}
            onClick={() => {
              setPicked(page.id);
              startMetaSignIn({ ...signIn, pageId: page.id });
            }}
          >
            {page.name}
            <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  );
}
