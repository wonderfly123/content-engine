import Link from "next/link";
import { LINK_FAILED } from "@/lib/auth/password-reset";
import { TEXT_LINK } from "../form-styles";
import { LoginShell } from "../login-shell";
import { ResetForm } from "./reset-form";

export const metadata = { title: "Reset password · Nekter", robots: { index: false } };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <LoginShell>
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {LINK_FAILED}
        </p>
      )}
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Reset your password</h1>
        <p className="mt-2 text-sm text-gray-600">We&apos;ll email you a link to choose a new one.</p>
        <p className="mt-1 text-sm text-gray-600">Sign in with Google? Use this to set a password for the first time.</p>
      </div>
      <ResetForm />
      <p className="text-center text-sm text-gray-600">
        <Link href="/login" className={TEXT_LINK}>
          Back to sign in
        </Link>
      </p>
    </LoginShell>
  );
}
