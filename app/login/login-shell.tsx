import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/public/site-chrome";

const FOOTER_LINK = "rounded-sm underline-offset-4 hover:text-gray-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500";

/** The frame of the sign-in pages: the brand panel on the left, the page's own content on the right, the policy links under it. */
export function LoginShell({ children }: { children: ReactNode }) {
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
          {children}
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
