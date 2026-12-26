import Link from "next/link";
import { RESET_PATH } from "@/lib/auth/password-reset";
import { safeNext } from "@/lib/auth/return-path";
import { SIGN_UP_PATH } from "@/lib/auth/sign-up";
import { TEXT_LINK } from "./form-styles";
import { GoogleButton } from "./google-button";
import { LoginShell } from "./login-shell";
import { PasswordForm } from "./password-form";
import { RequestAccessForm } from "./request-access-form";

export const metadata = { title: "Sign in · Nekter" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string; requested?: string }> }) {
  const { error, next: asked, requested } = await searchParams;
  // Where to land after signing in (a same-site path only), e.g. back on the Claude consent page.
  const next = safeNext(asked);
  return (
    <LoginShell>
      {requested === "1" && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          That sign-in doesn&apos;t have a Nekter account yet. We&apos;ve added you to the list and will email you when it&apos;s ready.
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error === "setup" ? "We couldn't finish setting up your account. Please sign in again." : "Sign in failed. Please try again."}
        </p>
      )}
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Sign in</h1>
        <p className="mt-2 text-sm text-gray-600">Welcome back.</p>
      </div>
      {/* Two ways in: Google, or email and password. /login/sign-up makes a password account and /login/reset sets or
          resets a password. An account is not access: either way in, only invited or approved people get into the app,
          and anyone else is listed as a request (lib/auth/access-requests.ts). /login/review (not linked here) is the
          password form on its own, for app reviewers. */}
      <GoogleButton next={next} />
      <div aria-hidden="true" className="h-px bg-gray-200" />
      <div className="flex flex-col gap-3">
        <PasswordForm next={next} />
        <p className="flex justify-center gap-6 text-sm text-gray-600">
          <Link href={RESET_PATH} className={TEXT_LINK}>
            Forgot password?
          </Link>
          <Link href={SIGN_UP_PATH} className={TEXT_LINK}>
            Create an account
          </Link>
        </p>
      </div>
      <div aria-hidden="true" className="h-px bg-gray-200" />
      <RequestAccessForm />
    </LoginShell>
  );
}
