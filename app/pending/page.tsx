import { redirect } from "next/navigation";
import { SETUP_PATH } from "@/lib/auth/access";
import { getAccess } from "@/lib/auth/session";
import { PendingActions } from "./pending-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Waiting for approval · Nekter" };

/**
 * Where someone lands while an admin has not approved them yet (or after their access was switched off).
 * Approved people are moved on at once; the app's own gate then sends a brand-new workspace owner to /onboarding.
 */
export default async function PendingPage() {
  const access = await getAccess();
  if (!access) redirect("/login");
  if (access.status === "active") redirect("/dashboard");
  // Signed in but never set up (no status recorded yet): /auth/welcome records them as waiting.
  if (access.status === "pending") redirect(SETUP_PATH);
  const disabled = access.status === "disabled";
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-6">
      <div className="w-full max-w-md rounded-xl border bg-card p-8 text-center shadow-sm">
        <h1 className="mb-2 text-2xl font-semibold tracking-tight">
          {disabled ? "Your access has been disabled" : "Waiting for approval"}
        </h1>
        <p className="mb-6 text-sm text-muted-foreground">
          {disabled
            ? "Contact an admin if you think this is a mistake."
            : "An admin needs to approve your account. This page checks again every 30 seconds and takes you in as soon as you're approved."}
        </p>
        <p className="mb-6 text-sm font-medium">{access.email}</p>
        <PendingActions disabled={disabled} />
      </div>
    </div>
  );
}
