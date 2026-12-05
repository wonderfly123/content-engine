import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Claude connector · Nekter" };
export const dynamic = "force-dynamic";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-6">
      <div className="w-full max-w-sm space-y-6 rounded-xl border bg-card p-8 shadow-sm">{children}</div>
    </div>
  );
}

function Problem({ message }: { message: string }) {
  return (
    <Shell>
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Nekter</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message}</p>
      </div>
    </Shell>
  );
}

/** Where Claude (or any app that asks to connect) sends people to approve or turn down the connection. Supabase sends them here with ?authorization_id=. */
export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ authorization_id?: string; failed?: string }> }) {
  const { authorization_id: authorizationId, failed } = await searchParams;
  if (!authorizationId) return <Problem message="This page opens from an app that wants to connect to Nekter. Start the connection from that app." />;

  const supabase = await createClient();
  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
  if (error || !data) return <Problem message="This connection request has expired or isn't yours. Start it again from the app." />;
  // Already approved before: straight back to the app.
  if (!("authorization_id" in data)) redirect(data.redirect_url);

  const clientName = data.client.name || "An app";
  let returnsTo = "";
  try {
    returnsTo = new URL(data.redirect_uri).host;
  } catch {
    // Not a web address (a custom app scheme); show nothing rather than guess.
  }

  return (
    <Shell>
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Connect {clientName}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{data.user.email}</span>
        </p>
      </div>
      <p className="text-sm">
        {clientName} will be able to use Nekter as you, within the limits your organization admin sets on the Claude connector page and your own role.
      </p>
      {returnsTo && <p className="text-xs text-muted-foreground">After you choose, you&apos;ll go back to {returnsTo}.</p>}
      {failed && (
        <p className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive" role="alert">
          That didn&apos;t go through. Please try again.
        </p>
      )}
      <form action="/oauth/consent/decide" method="post" className="flex gap-3">
        <input type="hidden" name="authorization_id" value={data.authorization_id} />
        <Button type="submit" name="decision" value="deny" variant="outline" className="h-11 flex-1">
          Deny
        </Button>
        <Button type="submit" name="decision" value="approve" className="h-11 flex-1">
          Approve
        </Button>
      </form>
    </Shell>
  );
}
