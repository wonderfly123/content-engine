/**
 * The rules of "Create an account" (app/login/sign-up): an email and password account, for people whose
 * address is not a Google account. It makes a sign-in only; who gets into the app is decided after the
 * email is confirmed, as for Google (./access-requests). Pure, so it is tested without a browser or Supabase.
 */
import { z } from "zod";
import { MISMATCH, passwordFields, passwordsMatch, WEAK_PASSWORD } from "./password-reset";

export const SIGN_UP_PATH = "/login/sign-up";

/** Shown whether or not the address already had an account. */
export const CONFIRM_SENT = "Check your email for a link to confirm your address.";
/** The request never reached Supabase. */
export const SIGN_UP_FAILED = "Couldn't create your account. Please try again.";

export const signUpSchema = z
  .object({ email: z.string().trim().max(254).email("Enter your email address.") })
  .merge(passwordFields)
  .refine(passwordsMatch, MISMATCH);

/**
 * What to show when signing up returns an error: null means show CONFIRM_SENT all the same. A weak
 * password is refused whoever asks, so it is said; any other answer can depend on the account existing.
 */
export function signUpFailure(error: { status?: number; code?: string } | null): string | null {
  if (!error) return null;
  if (error.code === "weak_password") return WEAK_PASSWORD;
  return error.status ? null : SIGN_UP_FAILED;
}
