"use client";

import { useState, type FormEvent } from "react";
import { MAX_PASSWORD, MIN_PASSWORD } from "@/lib/auth/password-reset";
import { CONFIRM_SENT, SIGN_UP_FAILED, signUpFailure, signUpSchema } from "@/lib/auth/sign-up";
import { createClient } from "@/lib/supabase/browser";
import { FIELD, LABEL, PRIMARY_BUTTON } from "../form-styles";

export function SignUpForm() {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = signUpSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      setError({ message: issue.message, field: String(issue.path[0]) });
      return;
    }
    setState("sending");
    setError(null);
    try {
      const { email, password } = parsed.data;
      // Email confirmation is on, so no session comes back: the emailed link returns through /auth/callback.
      const { error: refused } = await createClient().auth.signUp({
        email,
        password,
        options: { emailRedirectTo: `${window.location.origin}/auth/callback?next=/dashboard` },
      });
      const failure = signUpFailure(refused);
      setError(failure ? { message: failure } : null);
      setState(failure ? "idle" : "sent");
    } catch {
      setError({ message: SIGN_UP_FAILED });
      setState("idle");
    }
  };

  if (state === "sent") {
    return (
      <p role="status" className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
        {CONFIRM_SENT}
      </p>
    );
  }

  const field = (name: string) => ({
    id: `signup-${name}`,
    name,
    required: true,
    className: `${FIELD} h-10`,
    "aria-invalid": error?.field === name ? true : undefined,
  });

  return (
    // method="post": a submit before the page is interactive must never put the password in the address.
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div>
        <label htmlFor="signup-email" className={LABEL}>
          Email
        </label>
        <input {...field("email")} type="email" autoComplete="username" maxLength={254} />
      </div>
      <div>
        <label htmlFor="signup-password" className={LABEL}>
          Password <span className="font-normal text-gray-400">(at least {MIN_PASSWORD} characters)</span>
        </label>
        <input {...field("password")} type="password" autoComplete="new-password" maxLength={MAX_PASSWORD} />
      </div>
      <div>
        <label htmlFor="signup-confirm" className={LABEL}>
          Confirm password
        </label>
        <input {...field("confirm")} type="password" autoComplete="new-password" maxLength={MAX_PASSWORD} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error.message}
        </p>
      )}
      <button type="submit" disabled={state === "sending"} className={PRIMARY_BUTTON}>
        {state === "sending" ? "Creating…" : "Create account"}
      </button>
    </form>
  );
}
