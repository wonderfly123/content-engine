import { connection } from "next/server";
import { getAccess } from "@/lib/auth/session";
import { currentView } from "@/lib/auth/support-view";
import { StopViewingButton } from "./stop-viewing-button";

/**
 * Fixed bar on every signed-in page while a Nekter Support person is viewing an organization. It renders nothing for
 * everyone else, and asks the database nothing unless the caller is Nekter Support (`currentView` checks first).
 */
export async function SupportViewBanner() {
  await connection();
  const access = await getAccess().catch(() => null);
  if (!access || access.role !== "support") return null;
  const view = await currentView(access).catch(() => null);
  if (!view) return null;
  return (
    <div role="status" className="fixed inset-x-0 bottom-0 z-50 flex items-center justify-center gap-3 bg-amber-500 px-4 py-2 text-sm font-medium text-black shadow-lg">
      <span>Viewing {view.organization} as Nekter Support. Read-only.</span>
      <StopViewingButton />
    </div>
  );
}
