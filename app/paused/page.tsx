import { redirect } from "next/navigation";
import { PendingActions } from "@/app/pending/pending-actions";
import { PAUSED_MESSAGE, pausedPageState } from "@/lib/auth/paused";
import { SITE } from "@/lib/site";

export const dynamic = "force-dynamic";
export const metadata = { title: "Organization paused · Nekter" };

/**
 * Where a person lands when every organization they belong to has been paused by Nekter Support. Anyone else is moved on:
 * signed-out people to sign in, everyone else into the app. This page grants no access to the organization.
 */
export default async function PausedPage() {
  const state = await pausedPageState();
  if (state.kind === "login") redirect("/login");
  if (state.kind === "dashboard") redirect("/dashboard");
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-6">
      <div className="w-full max-w-md rounded-xl border bg-card p-8 text-center shadow-sm">
        <h1 className="mb-2 text-2xl font-semibold tracking-tight">Organization paused</h1>
        <p className="mb-2 text-sm text-muted-foreground">
          {PAUSED_MESSAGE}
          {SITE.supportEmail && (
            <>
              {" "}
              <a className="underline underline-offset-2" href={`mailto:${SITE.supportEmail}`}>
                {SITE.supportEmail}
              </a>
            </>
          )}
        </p>
        <p className="mb-6 text-sm text-muted-foreground">{state.organizations.join(", ")}</p>
        <p className="mb-6 text-sm font-medium">{state.email}</p>
        <PendingActions />
      </div>
    </div>
  );
}
