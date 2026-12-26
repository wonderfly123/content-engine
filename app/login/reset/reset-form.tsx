"use client";

import { useState, type FormEvent } from "react";
import { BAD_EMAIL, RESET_FAILED, RESET_SENT, resetFailure, resetSchema, UPDATE_PASSWORD_PATH } from "@/lib/auth/password-reset";
import { createClient } from "@/lib/supabase/browser";
import { FIELD, LABEL, PRIMARY_BUTTON } from "../form-styles";

export function ResetForm() {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = resetSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    if (!parsed.success) {
      setError(BAD_EMAIL);
      return;
    }
    setState("sending");
    setError(null);
    try {
      // The link comes back through /auth/callback, which exchanges its code for a session like a Google return.
      const { error: refused } = await createClient().auth.resetPasswordForEmail(parsed.data.email, {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(UPDATE_PASSWORD_PATH)}`,
      });
      const failure = resetFailure(refused);
      setError(failure);
      setState(failure ? "idle" : "sent");
    } catch {
      setError(RESET_FAILED);
      setState("idle");
    }
  };

  if (state === "sent") {
    return (
      <p role="status" className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
        {RESET_SENT}
      </p>
    );
  }

  return (
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div>
        <label htmlFor="reset-email" className={LABEL}>
          Email
        </label>
        <input id="reset-email" name="email" type="email" autoComplete="username" required maxLength={254} className={`${FIELD} h-10`} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <button type="submit" disabled={state === "sending"} className={PRIMARY_BUTTON}>
        {state === "sending" ? "Sending…" : "Send link"}
      </button>
    </form>
  );
}
