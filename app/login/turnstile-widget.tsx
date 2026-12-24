"use client";

import Script from "next/script";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";

interface TurnstileOptions {
  sitekey: string;
  action: string;
  appearance: "always" | "execute" | "interaction-only";
  size: "normal" | "flexible" | "compact";
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileOptions) => string | undefined;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export interface TurnstileHandle {
  /** Tokens are single use: ask for a new one after each send. */
  reset: () => void;
}

/**
 * The Turnstile check inside a form. It adds a hidden "cf-turnstile-response" input, and shows nothing
 * unless Cloudflare needs the person to interact.
 */
export const TurnstileWidget = forwardRef<TurnstileHandle, { siteKey: string; action: string }>(function TurnstileWidget({ siteKey, action }, ref) {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  // Does nothing until the script has loaded, or when the widget is already there.
  const render = useCallback(() => {
    if (!window.turnstile || !container.current || widgetId.current !== null) return;
    widgetId.current = window.turnstile.render(container.current, { sitekey: siteKey, action, appearance: "interaction-only", size: "flexible" }) ?? null;
  }, [siteKey, action]);

  useEffect(() => {
    render();
    return () => {
      if (widgetId.current !== null) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [render]);

  useImperativeHandle(ref, () => ({
    reset: () => {
      if (widgetId.current !== null) window.turnstile?.reset(widgetId.current);
    },
  }));

  return (
    <>
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" strategy="afterInteractive" onReady={render} />
      <div ref={container} />
    </>
  );
});
