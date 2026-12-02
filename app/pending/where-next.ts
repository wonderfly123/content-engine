import { storedStatus } from "@/lib/auth/access";

/**
 * Where the waiting page sends someone after re-issuing their session: into the app once they are
 * active, otherwise nowhere (null: stay, and let the page re-read its own state, which shows the
 * "disabled" wording if they were turned down).
 */
export function whereAfterRefresh(appMetadata: Record<string, unknown> | null | undefined): string | null {
  return storedStatus(appMetadata) === "active" ? "/dashboard" : null;
}
