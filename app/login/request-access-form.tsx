"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { cleanHandleInput } from "@/lib/auth/instagram-field";
import { TurnstileWidget, type TurnstileHandle } from "./turnstile-widget";

const FAILED = "Couldn't send your request. Please try again.";
/** Remembers in this browser that a request was sent, so a refresh does not ask again. */
const REQUESTED_KEY = "nekter-access-requested";
const REMEMBER_MS = 30 * 24 * 3_600_000;
/** Unset where Turnstile is not configured: the form then has no check. */
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
const LABEL = "block text-sm font-medium text-gray-700";
const FIELD =
  "mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 text-base text-gray-900 shadow-sm placeholder:text-gray-400 focus-visible:border-orange-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 aria-invalid:border-red-500 sm:text-sm";

/** Rewrites the box as it is typed or pasted into, keeping the caret where the person was. */
function cleanHandle({ target }: ChangeEvent<HTMLInputElement>) {
  const value = cleanHandleInput(target.value);
  if (value === target.value) return;
  const caret = cleanHandleInput(target.value.slice(0, target.selectionStart ?? target.value.length)).length;
  target.value = value;
  target.setSelectionRange(caret, caret);
}

/** "New to Nekter?": the short form that asks for access (POST /auth/request-access). */
export function RequestAccessForm() {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const turnstile = useRef<TurnstileHandle>(null);

  // Read after mount, so the server's markup and the browser's first render match.
  useEffect(() => {
    try {
      const at = Date.parse(localStorage.getItem(REQUESTED_KEY) ?? "");
      if (Date.now() - at < REMEMBER_MS) setState("sent");
    } catch {
      // Storage is unavailable: show the form.
    }
  }, []);

  const startOver = () => {
    try {
      localStorage.removeItem(REQUESTED_KEY);
    } catch {
      // Nothing was stored.
    }
    setState("idle");
  };

  /** The props every visible field shares. The inputs are uncontrolled: the DOM holds the values. */
  const field = (name: string) => ({
    id: `request-${name}`,
    name,
    "aria-invalid": error?.field === name ? true : undefined,
    "aria-describedby": error?.field === name ? "request-error" : undefined,
  });

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Read from the form itself: browser autofill can fill a field without React hearing of it.
    const values = Object.fromEntries(Array.from(new FormData(e.currentTarget), ([key, value]) => [key, String(value).trim()]));
    if (SITE_KEY && !values["cf-turnstile-response"]) {
      setError({ message: "Still checking you're not a bot. Try again in a moment.", field: "turnstile" });
      return;
    }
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
      try {
        localStorage.setItem(REQUESTED_KEY, new Date().toISOString());
      } catch {
        // Storage is unavailable: the form shows again after a refresh.
      }
      setState("sent");
    } catch {
      setError({ message: FAILED });
      setState("idle");
    } finally {
      turnstile.current?.reset();
    }
  };

  if (state === "sent") {
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="status" className="w-full rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
          You&apos;re on the list. We&apos;ll email you when your account is ready.
        </p>
        <button type="button" onClick={startOver} className="text-sm text-gray-500 underline hover:text-gray-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500">
          Use a different email
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <h2 className="font-semibold text-gray-900">New to Nekter?</h2>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="request-firstName" className={LABEL}>
            First name
          </label>
          <input {...field("firstName")} type="text" autoComplete="given-name" required maxLength={40} className={`${FIELD} h-10`} />
        </div>
        <div>
          <label htmlFor="request-lastName" className={LABEL}>
            Last name
          </label>
          <input {...field("lastName")} type="text" autoComplete="family-name" required maxLength={40} className={`${FIELD} h-10`} />
        </div>
      </div>
      <div>
        <label htmlFor="request-email" className={LABEL}>
          Email
        </label>
        <input {...field("email")} type="email" autoComplete="email" required maxLength={254} className={`${FIELD} h-10`} />
      </div>
      <div>
        <label htmlFor="request-instagram" className={LABEL}>
          Instagram handle
        </label>
        <div
          className={`mt-1 flex h-10 w-full items-center rounded-lg border bg-white px-3 text-base shadow-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-orange-500 sm:text-sm ${
            error?.field === "instagram" ? "border-red-500" : "border-gray-200 focus-within:border-orange-500"
          }`}
        >
          <span aria-hidden="true" className="select-none text-gray-400">
            instagram.com/
          </span>
          {/* No maxLength: it would cut a pasted link short before it is cleaned. */}
          <input {...field("instagram")} onChange={cleanHandle} type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} required placeholder="yourbrand" className="h-full min-w-0 flex-1 bg-transparent text-gray-900 outline-none placeholder:text-gray-400" />
        </div>
      </div>
      <div>
        <label htmlFor="request-reason" className={LABEL}>
          What will you use Nekter for? <span className="font-normal text-gray-400">(optional)</span>
        </label>
        <textarea {...field("reason")} rows={3} maxLength={500} placeholder="Your brand, what you post, anything we should know" className={`${FIELD} resize-none py-2`} />
      </div>
      {/* Honeypot: off screen and out of the tab order, so only a bot fills it in. */}
      <div aria-hidden="true" className="absolute -left-[9999px]">
        <input type="text" name="website" tabIndex={-1} autoComplete="off" />
      </div>
      {SITE_KEY && <TurnstileWidget ref={turnstile} siteKey={SITE_KEY} action="request_access" />}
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
