"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCurrentUser } from "@/components/layout/user-menu";
import { shouldShowWelcome, welcomeKey } from "@/lib/onboarding/welcome";

/** One-time welcome with the Claude connector steps. Seen-state is kept per user in this browser. */
export function WelcomeDialog() {
  const user = useCurrentUser();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Set once the dialog has been decided for this visit, so a storage-blocked browser sees it once at most.
  const decided = useRef(false);
  const userId = user?.userId ?? null;

  useEffect(() => {
    if (decided.current || !userId) return;
    let seen: string | null = null;
    try {
      seen = window.localStorage.getItem(welcomeKey(userId));
    } catch {
      // Storage blocked: show once per visit.
    }
    if (shouldShowWelcome(pathname, seen, userId)) {
      decided.current = true;
      setOpen(true);
    }
  }, [pathname, userId]);

  const close = () => {
    setOpen(false);
    if (!userId) return;
    try {
      window.localStorage.setItem(welcomeKey(userId), "1");
    } catch {
      // Not remembered, but it stays closed for this visit.
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Welcome to Nekter</DialogTitle>
          <DialogDescription>
            Your videos are edited by Claude Code on your own computer, connected to Nekter through the Claude connector. Set it up once; it takes about five minutes.
          </DialogDescription>
        </DialogHeader>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm">
          <li>Download the Claude desktop app and sign in.</li>
          <li>Open the Code tab at the top left.</li>
          <li>Paste the setup message from Nekter.</li>
          <li>Press Approve once in your browser.</li>
        </ol>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={close}>Later</Button>
          <Button asChild onClick={close}>
            <Link href="/claude-code">Set up the Claude connector</Link>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
