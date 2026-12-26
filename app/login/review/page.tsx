import Link from "next/link";
import { TEXT_LINK } from "../form-styles";
import { LoginShell } from "../login-shell";
import { PasswordForm } from "../password-form";

export const metadata = { title: "Reviewer sign in · Nekter", robots: { index: false } };

export default function ReviewLoginPage() {
  return (
    <LoginShell>
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Reviewer sign in</h1>
        <p className="mt-2 text-sm text-gray-600">
          For app reviewers who were given a login. Everyone else{" "}
          <Link href="/login" className={TEXT_LINK}>
            uses the main sign-in page
          </Link>
          .
        </p>
      </div>
      <PasswordForm />
    </LoginShell>
  );
}
