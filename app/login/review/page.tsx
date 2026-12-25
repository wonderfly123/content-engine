import Link from "next/link";
import { LoginShell } from "../login-shell";
import { ReviewForm } from "./review-form";

export const metadata = { title: "Reviewer sign in · Nekter", robots: { index: false } };

export default function ReviewLoginPage() {
  return (
    <LoginShell>
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Reviewer sign in</h1>
        <p className="mt-2 text-sm text-gray-600">
          For app reviewers who were given a login. Everyone else{" "}
          <Link href="/login" className="rounded-sm underline underline-offset-4 hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500">
            signs in with Google
          </Link>
          .
        </p>
      </div>
      <ReviewForm />
    </LoginShell>
  );
}
