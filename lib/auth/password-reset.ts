/**
 * The rules of "Forgot password?" (app/login/reset) and choosing a new password
 * (app/login/update-password), which is also how someone who signs in with Google sets a first
 * password. Pure, so it is tested without a browser or Supabase.
 */
import { z } from "zod";

export const RESET_PATH = "/login/reset";
export const UPDATE_PASSWORD_PATH = "/login/update-password";

export const MIN_PASSWORD = 10;
/** Supabase (bcrypt) reads no more than this. */
export const MAX_PASSWORD = 72;

/** Shown whether or not the email has an account. */
export const RESET_SENT = "If that email has an account, we've sent a link.";
export const BAD_EMAIL = "Enter your email address.";
/** The request never reached Supabase. */
export const RESET_FAILED = "Couldn't send the link. Please try again.";
export const LINK_FAILED = "That link didn't work. Ask for a new one and open it in this same browser.";

export const resetSchema = z.object({ email: z.string().trim().max(254).email() });

/** A new password and its second box, shared with sign-up (./sign-up). */
export const passwordFields = z.object({
  password: z
    .string()
    .min(MIN_PASSWORD, `Use at least ${MIN_PASSWORD} characters.`)
    .max(MAX_PASSWORD, `Use at most ${MAX_PASSWORD} characters.`),
  confirm: z.string(),
});
export const passwordsMatch = (v: { password: string; confirm: string }): boolean => v.password === v.confirm;
export const MISMATCH = { message: "Those passwords don't match.", path: ["confirm"] };

export const newPasswordSchema = passwordFields.refine(passwordsMatch, MISMATCH);

export const WEAK_PASSWORD = "That password is too easy to guess. Choose a stronger one.";

/**
 * What to show when asking for a link returns an error: null means show RESET_SENT all the same.
 * Any answer from the server (rate limit, mail failure) can depend on the account existing, so only a
 * request that got no answer is reported.
 */
export function resetFailure(error: { status?: number } | null): string | null {
  return error && !error.status ? RESET_FAILED : null;
}

/** What to show when Supabase refuses the new password. The person is signed in, so it can be specific. */
export function updateFailure(error: { status?: number; code?: string }): string {
  if (error.code === "same_password") return "Choose a password you haven't used here before.";
  if (error.code === "weak_password") return WEAK_PASSWORD;
  if (error.status === 401 || error.status === 403 || error.code === "reauthentication_needed") return "Your session has expired. Ask for a new link.";
  return "Couldn't save your password. Please try again.";
}
