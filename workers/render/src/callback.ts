/**
 * Sends the signed callback. Only fetch and Web Crypto, so the Durable Object (src/index.ts) and the local
 * end-to-end check (test/local-e2e.ts) use the same code.
 */
import { SIGNATURE_HEADER, signBody } from "./contract.ts";

/** True when the receiver answered below 500 (a refusal is logged by the caller, not retried). */
export async function deliverCallback(url: string, secret: string, body: string, log: (message: string) => void = () => undefined): Promise<boolean> {
  const signature = await signBody(secret, body);
  try {
    const res = await fetch(url, { method: "POST", body, headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signature }, signal: AbortSignal.timeout(30_000) });
    await res.body?.cancel();
    if (res.status >= 300 && res.status < 500) log(`callback refused: HTTP ${res.status}`);
    return res.status < 500;
  } catch (err) {
    log(`callback attempt failed: ${(err as Error).name}`);
    return false;
  }
}
