"use client";

import { useState, type FormEvent } from "react";
import { SETUP_PATH } from "@/lib/auth/access";
import { NO_MATCH, reviewSignInSchema, SIGN_IN_FAILED, signInFailure } from "@/lib/auth/review-sign-in";
import { createClient } from "@/lib/supabase/browser";
import { FIELD, LABEL, PRIMARY_BUTTON } from "./form-styles";

/** Email and password sign-in for an account that already exists (/login and /login/review). New accounts: ./sign-up. */
export function PasswordForm({ next = "/dashboard" }: { next?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Read from the form itself: browser autofill can fill a field without React hearing of it.
    const parsed = reviewSignInSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    if (!parsed.success) {
      setError(NO_MATCH);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { error: refused } = await createClient().auth.signInWithPassword(parsed.data);
      if (refused) {
        setError(signInFailure(refused));
        setBusy(false);
        return;
      }
      // The same last step as a Google return (lib/auth/finish-sign-in.ts): membership check, set-up, then on to `next`.
      window.location.assign(`${SETUP_PATH}?next=${encodeURIComponent(next)}`);
    } catch {
      setError(SIGN_IN_FAILED);
      setBusy(false);
    }
  };

  return (
    // method="post": a submit before the page is interactive must never put the password in the address.
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div>
        <label htmlFor="signin-email" className={LABEL}>
          Email
        </label>
        <input id="signin-email" name="email" type="email" autoComplete="username" required maxLength={254} className={`${FIELD} h-10`} />
      </div>
      <div>
        <label htmlFor="signin-password" className={LABEL}>
          Password
        </label>
        <input id="signin-password" name="password" type="password" autoComplete="current-password" required maxLength={200} className={`${FIELD} h-10`} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy} className={PRIMARY_BUTTON}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
