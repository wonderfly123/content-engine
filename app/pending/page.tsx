import { redirect } from "next/navigation";
import { SETUP_PATH } from "@/lib/auth/access";
import { getAccess } from "@/lib/auth/session";
import { SITE } from "@/lib/site";
import { PendingActions } from "./pending-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Access disabled · Nekter" };

/**
 * Where someone lands after Nekter Support switched their access off. Everyone else is moved on: active
 * people into the app, and anyone not set up yet (including an account still marked "waiting" from
 * the time sign-ups waited for approval) to /auth/welcome, which sets them up.
 */
export default async function PendingPage() {
  const access = await getAccess();
  if (!access) redirect("/login");
  if (access.status === "active") redirect("/dashboard");
  if (access.status !== "disabled") redirect(SETUP_PATH);
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-6">
      <div className="w-full max-w-md rounded-xl border bg-card p-8 text-center shadow-sm">
        <h1 className="mb-2 text-2xl font-semibold tracking-tight">Your access has been disabled</h1>
        <p className="mb-6 text-sm text-muted-foreground">Contact Nekter Support if you think this is a mistake.
          {SITE.supportEmail && (
            <>
              {" "}
              <a className="underline underline-offset-2" href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>
            </>
          )}
        </p>
        <p className="mb-6 text-sm font-medium">{access.email}</p>
        <PendingActions />
      </div>
    </div>
  );
}
