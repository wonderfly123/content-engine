"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCurrentUser } from "@/components/layout/user-menu";
import { useWelcomeStore } from "@/lib/stores/welcome-store";
import { createClient } from "@/lib/supabase/browser";
import { supabaseEnv } from "@/lib/supabase/env";
import { shouldShowWelcome, welcomeKey, WELCOME_SEEN_FIELD } from "@/lib/onboarding/welcome";

/** One-time welcome with the Claude connector steps. Seen-state is kept on the account (and cached per user in this browser). */
export function WelcomeDialog() {
  const user = useCurrentUser();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Set once the dialog has been decided for this visit, so a storage-blocked browser sees it once at most.
  const decided = useRef(false);
  const userId = user?.userId ?? null;
  // Other first-visit pop-ups wait until this one has been decided and closed.
  const setSettled = useWelcomeStore((s) => s.setSettled);

  useEffect(() => {
    // Without sign-in there is nobody to welcome.
    if (!supabaseEnv()) setSettled(true);
    if (decided.current || !userId) return;
    let cancelled = false;
    let seen: string | null = null;
    try {
      seen = window.localStorage.getItem(welcomeKey(userId));
    } catch {
      // Storage blocked: the account's own flag below still applies.
    }
    if (!shouldShowWelcome(pathname, seen, userId)) {
      setSettled(true);
      return;
    }
    // The lasting record is on the account, so a cleared cache or another computer does not bring the welcome back.
    const supabase = supabaseEnv() ? createClient() : null;
    void (supabase ? supabase.auth.getUser().then(({ data }) => data.user?.user_metadata?.[WELCOME_SEEN_FIELD] === true, () => false) : Promise.resolve(false)).then((onAccount) => {
      if (cancelled || decided.current) return;
      if (onAccount) {
        try {
          window.localStorage.setItem(welcomeKey(userId), "1");
        } catch {
          // Not cached; the account is asked again next visit.
        }
        setSettled(true);
        return;
      }
      decided.current = true;
      setSettled(false);
      setOpen(true);
    });
    return () => {
      cancelled = true;
    };
  }, [pathname, userId, setSettled]);

  const close = () => {
    setOpen(false);
    setSettled(true);
    if (!userId) return;
    try {
      window.localStorage.setItem(welcomeKey(userId), "1");
    } catch {
      // Not cached, but it stays closed for this visit and the account remembers.
    }
    if (supabaseEnv()) void createClient().auth.updateUser({ data: { [WELCOME_SEEN_FIELD]: true } }).catch(() => undefined);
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
