/**
 * The rules of the email and password sign-in form (app/login and app/login/review), for an account
 * that already exists. Pure, so it is tested without a browser or Supabase.
 */
import { z } from "zod";

/** The one line for a wrong email or password. It never says whether the email has an account. */
export const NO_MATCH = "That email and password did not match.";
/** Supabase could not be asked (offline, rate limit, its own error). */
export const SIGN_IN_FAILED = "Couldn't sign in. Please try again.";

export const reviewSignInSchema = z.object({
  email: z.string().trim().max(254).email(),
  password: z.string().min(1).max(200),
});
export type ReviewSignIn = z.infer<typeof reviewSignInSchema>;

/**
 * What to show when Supabase refuses. Every refusal of the details themselves (a 4xx other than the
 * rate limit) reads the same, so an unconfirmed account cannot be told apart from a missing one.
 */
export function signInFailure(error: { status?: number }): string {
  const { status } = error;
  return status && status >= 400 && status < 500 && status !== 429 ? NO_MATCH : SIGN_IN_FAILED;
}
