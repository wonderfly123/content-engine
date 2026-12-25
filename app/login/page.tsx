import { safeNext } from "@/lib/auth/return-path";
import { GoogleButton } from "./google-button";
import { LoginShell } from "./login-shell";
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
          That Google account doesn&apos;t have a Nekter account yet. We&apos;ve added you to the list and will email you when it&apos;s ready.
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
      {/* Google is how people sign in. The only other door is /login/review (not linked here): an email and password
          sign-in for app reviewers, whose account and membership are made by hand. There is no sign-up or password reset. */}
      <GoogleButton next={next} />
      <div aria-hidden="true" className="h-px bg-gray-200" />
      <RequestAccessForm />
    </LoginShell>
  );
}
