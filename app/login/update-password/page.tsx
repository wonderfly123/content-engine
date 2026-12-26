import { redirect } from "next/navigation";
import { RESET_PATH } from "@/lib/auth/password-reset";
import { createClient } from "@/lib/supabase/server";
import { LoginShell } from "../login-shell";
import { UpdatePasswordForm } from "./update-password-form";

export const metadata = { title: "New password · Nekter", robots: { index: false } };
// Reads the session on every request, so it is never built ahead of time.
export const dynamic = "force-dynamic";

export default async function UpdatePasswordPage() {
  // Public like the rest of /login, so it checks the session itself (the emailed link makes one).
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect(`${RESET_PATH}?error=link`);
  return (
    <LoginShell>
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Choose a password</h1>
        <p className="mt-2 text-sm text-gray-600">For {data.user.email}.</p>
      </div>
      <UpdatePasswordForm />
    </LoginShell>
  );
}
