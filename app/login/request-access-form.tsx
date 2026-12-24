"use client";

import { useState, type FormEvent } from "react";

const FAILED = "Couldn't send your request. Please try again.";
const EMPTY = { name: "", email: "", instagram: "", reason: "", website: "" };
const LABEL = "block text-sm font-medium text-gray-700";
const FIELD =
  "mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 text-base text-gray-900 shadow-sm placeholder:text-gray-400 focus-visible:border-orange-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 aria-invalid:border-red-500 sm:text-sm";

/** "New to Nekter?": the short form that asks for access (POST /auth/request-access). */
export function RequestAccessForm() {
  const [values, setValues] = useState(EMPTY);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);

  /** The props every visible field shares. */
  const field = (name: keyof typeof EMPTY) => ({
    id: `request-${name}`,
    name,
    value: values[name],
    onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: e.target.value })),
    "aria-invalid": error?.field === name ? true : undefined,
    "aria-describedby": error?.field === name ? "request-error" : undefined,
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setState("sending");
    setError(null);
    try {
      const res = await fetch("/auth/request-access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values) });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; field?: string };
      if (!res.ok || !json.ok) {
        setError({ message: json.error ?? FAILED, field: json.field });
        setState("idle");
        return;
      }
      setState("sent");
    } catch {
      setError({ message: FAILED });
      setState("idle");
    }
  };

  if (state === "sent") {
    return (
      <p role="status" className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
        You&apos;re on the list. We&apos;ll email you when your account is ready.
      </p>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <h2 className="font-semibold text-gray-900">New to Nekter?</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="request-name" className={LABEL}>
            Name
          </label>
          <input {...field("name")} type="text" autoComplete="name" required maxLength={80} className={`${FIELD} h-10`} />
        </div>
        <div>
          <label htmlFor="request-email" className={LABEL}>
            Email
          </label>
          <input {...field("email")} type="email" autoComplete="email" required maxLength={254} className={`${FIELD} h-10`} />
        </div>
      </div>
      <div>
        <label htmlFor="request-instagram" className={LABEL}>
          Instagram handle <span className="font-normal text-gray-400">(optional)</span>
        </label>
        <input {...field("instagram")} type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={200} placeholder="@yourbrand" className={`${FIELD} h-10`} />
      </div>
      <div>
        <label htmlFor="request-reason" className={LABEL}>
          What will you use Nekter for? <span className="font-normal text-gray-400">(optional)</span>
        </label>
        <textarea {...field("reason")} rows={3} maxLength={500} placeholder="Your brand, what you post, anything we should know" className={`${FIELD} resize-none py-2`} />
      </div>
      {/* Honeypot: off screen and out of the tab order, so only a bot fills it in. */}
      <div aria-hidden="true" className="absolute -left-[9999px]">
        <input type="text" name="website" tabIndex={-1} autoComplete="off" value={values.website} onChange={(e) => setValues((v) => ({ ...v, website: e.target.value }))} />
      </div>
      {error && (
        <p id="request-error" role="alert" className="text-sm text-red-600">
          {error.message}
        </p>
      )}
      <button
        type="submit"
        disabled={state === "sending"}
        className="h-11 w-full rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 text-sm font-semibold text-white shadow-sm transition-all hover:from-amber-600 hover:to-orange-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 disabled:opacity-60"
      >
        {state === "sending" ? "Sending…" : "Request access"}
      </button>
    </form>
  );
}
