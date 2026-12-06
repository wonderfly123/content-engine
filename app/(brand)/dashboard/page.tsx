import { getAccess } from "@/lib/auth/session";
import { hasUsedConnector } from "@/lib/mcp/first-use";
import { DashboardView } from "@/components/dashboard/dashboard-view";

// Reads the signed-in person's session, so it is rendered per request and never prerendered at build time.
export const dynamic = "force-dynamic";

/** Reads, on the server, whether this person's Claude has used the connector, so the setup banner can stay away on every device. */
export default async function DashboardPage() {
  const access = await getAccess();
  const connectorUsed = access ? await hasUsedConnector(access.userId) : false;
  return <DashboardView connectorUsed={connectorUsed} />;
}
