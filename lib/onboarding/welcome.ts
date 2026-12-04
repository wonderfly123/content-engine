/** Paths where the welcome dialog stays out of the way: sign-up, and the setup page it links to. */
const HIDDEN_PREFIXES = ["/onboarding", "/claude-code"];

export const WELCOME_SEEN_PREFIX = "nekter:welcome-seen:";

/** The field on the account (Supabase user metadata) that records the welcome was seen, on any device. */
export const WELCOME_SEEN_FIELD = "nekter_welcome_seen";

export const welcomeKey = (userId: string) => `${WELCOME_SEEN_PREFIX}${userId}`;

/** Whether the one-time welcome dialog should open: signed in, not on a hidden page, and not seen yet. */
export function shouldShowWelcome(pathname: string | null, seenFlag: string | null, userId: string | null | undefined): boolean {
  if (!userId || !pathname) return false;
  if (seenFlag === "1") return false;
  return !HIDDEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
