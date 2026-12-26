"use client";

import { useState, type FormEvent } from "react";
import { SETUP_PATH } from "@/lib/auth/access";
import { MAX_PASSWORD, MIN_PASSWORD, newPasswordSchema, updateFailure } from "@/lib/auth/password-reset";
import { createClient } from "@/lib/supabase/browser";
import { FIELD, LABEL, PRIMARY_BUTTON } from "../form-styles";

export function UpdatePasswordForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = newPasswordSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      setError({ message: issue.message, field: String(issue.path[0]) });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { error: refused } = await createClient().auth.updateUser({ password: parsed.data.password });
      if (refused) {
        setError({ message: updateFailure(refused) });
        setBusy(false);
        return;
      }
      // The same last step as every sign-in (lib/auth/finish-sign-in.ts), then on into the app.
      window.location.assign(SETUP_PATH);
    } catch {
      setError({ message: updateFailure({}) });
      setBusy(false);
    }
  };

  const field = (name: string) => ({
    id: `new-${name}`,
    name,
    type: "password",
    autoComplete: "new-password",
    required: true,
    maxLength: MAX_PASSWORD,
    className: `${FIELD} h-10`,
    "aria-invalid": error?.field === name ? true : undefined,
  });

  return (
    // method="post": a submit before the page is interactive must never put the password in the address.
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div>
        <label htmlFor="new-password" className={LABEL}>
          New password <span className="font-normal text-gray-400">(at least {MIN_PASSWORD} characters)</span>
        </label>
        <input {...field("password")} />
      </div>
      <div>
        <label htmlFor="new-confirm" className={LABEL}>
          Confirm password
        </label>
        <input {...field("confirm")} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error.message}
        </p>
      )}
      <button type="submit" disabled={busy} className={PRIMARY_BUTTON}>
        {busy ? "Saving…" : "Save password"}
      </button>
    </form>
  );
}
