import Link from "next/link";
import { Logo } from "@/components/public/site-chrome";
import { safeNext } from "@/lib/auth/return-path";
import { GoogleButton } from "./google-button";
import { RequestAccessForm } from "./request-access-form";

export const metadata = { title: "Sign in · Nekter" };

const FOOTER_LINK = "rounded-sm underline-offset-4 hover:text-gray-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string; requested?: string }> }) {
  const { error, next: asked, requested } = await searchParams;
  // Where to land after signing in (a same-site path only), e.g. back on the Claude consent page.
  const next = safeNext(asked);
  return (
    // Always light, like the public website.
    <main className="grid min-h-screen w-full bg-[#fafafa] text-gray-900 [color-scheme:light] lg:grid-cols-2">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-gray-900 p-12 lg:flex">
        <Logo dark />
        <div className="relative z-10">
          <p className="text-5xl font-bold leading-tight text-white">
            Quality content
            <br />
            <span className="bg-gradient-to-r from-amber-400 to-orange-500 bg-clip-text text-transparent">at scale.</span>
          </p>
          <p className="mt-4 text-lg text-gray-400">Edited by AI, approved by you.</p>
        </div>
        <div aria-hidden="true" className="absolute -bottom-20 -right-20 h-72 w-72 rounded-full bg-orange-500/20 blur-3xl" />
        <span />
      </section>

      <section className="flex flex-col items-center px-6 py-8">
        <div className="flex w-full max-w-md flex-1 flex-col justify-center gap-6">
          <div className="flex justify-center lg:hidden">
            <Logo />
          </div>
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
          {/* Google is the only way in: no email and password accounts. */}
          <GoogleButton next={next} />
          <div aria-hidden="true" className="h-px bg-gray-200" />
          <RequestAccessForm />
        </div>
        <footer className="mt-8 flex gap-6 text-xs text-gray-500">
          <Link href="/privacy" className={FOOTER_LINK}>
            Privacy
          </Link>
          <Link href="/terms" className={FOOTER_LINK}>
            Terms
          </Link>
          <Link href="/data-deletion" className={FOOTER_LINK}>
            Data deletion
          </Link>
        </footer>
      </section>
    </main>
  );
}
