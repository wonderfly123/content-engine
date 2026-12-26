import Link from "next/link";
import { TEXT_LINK } from "../form-styles";
import { LoginShell } from "../login-shell";
import { SignUpForm } from "./sign-up-form";

export const metadata = { title: "Create an account · Nekter", robots: { index: false } };

export default function SignUpPage() {
  return (
    <LoginShell>
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Create an account</h1>
        <p className="mt-2 text-sm text-gray-600">Use the email you were invited with. Without an invitation, we&apos;ll add you to the access list.</p>
      </div>
      <SignUpForm />
      <p className="text-center text-sm text-gray-600">
        Already have an account?{" "}
        <Link href="/login" className={TEXT_LINK}>
          Sign in
        </Link>
      </p>
    </LoginShell>
  );
}
