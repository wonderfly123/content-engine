import { Button } from "@/components/ui/button";

/** What a person whose access was switched off can do here: sign out. */
export function PendingActions() {
  return (
    <form action="/auth/signout" method="post">
      <Button type="submit" variant="ghost" className="w-full">Sign out</Button>
    </form>
  );
}
