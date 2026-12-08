"use client";

import { Input } from "@/components/ui/input";
import { checkCollaborators, splitCollaborators, type CollaboratorsResult } from "@/lib/publishing/collaborators";

/** What the "Collab with" field shows for a cut that already has collaborators. */
export const collabText = (names: readonly string[] | undefined): string => (names ?? []).map((n) => `@${n}`).join(", ");

/** The typed text as a checked list: the clean usernames, or the problem in plain words. */
export const checkCollabText = (text: string): CollaboratorsResult => checkCollaborators(splitCollaborators(text));

/** "Collab with" in Final review: up to 3 Instagram usernames to invite on the post. Not shown for a Story. */
export function CollabWith({ id, value, onChange, problem }: { id: string; value: string; onChange: (text: string) => void; problem: string | null }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">Collab with</label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="@username, @another (up to 3)" aria-invalid={problem ? true : undefined} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      {problem ? (
        <p className="text-xs text-destructive">{problem}</p>
      ) : (
        <p className="text-xs text-muted-foreground">Each account gets an invite. The post shows on their profile once they accept.</p>
      )}
    </div>
  );
}
