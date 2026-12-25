"use client";

import { ExternalLink, Facebook, Instagram } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { startMetaSignIn } from "@/lib/connections/meta-connect";
import { metaButton, type MetaStatusLine } from "@/lib/connections/meta-status";
import { cn } from "@/lib/utils";

interface MetaConnectCardProps {
  brandId: string;
  lines: MetaStatusLine[];
  /** Public Meta App ID, exposed via NEXT_PUBLIC_META_APP_ID env. */
  appId?: string;
  /** Redirect URI registered with Meta. */
  redirectUri?: string;
  /** The Meta permissions to ask for, worked out on the server for the brand's organization. */
  scopes: string[];
}

/** Settings > Social accounts: one Meta sign-in covers Facebook and Instagram. */
export function MetaConnectCard({ brandId, lines, appId, redirectUri, scopes }: MetaConnectCardProps) {
  const button = metaButton(lines);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Instagram and Facebook</CardTitle>
        <CardDescription>One Meta sign-in connects your Facebook Page and the Instagram professional account linked to it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {appId && redirectUri ? (
          <Button variant={button.variant} size="sm" onClick={() => startMetaSignIn({ brandId, appId, redirectUri, scopes })}>
            {button.label}
            <ExternalLink className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            Meta OAuth is not configured. Set <code>NEXT_PUBLIC_META_APP_ID</code> and <code>META_OAUTH_REDIRECT_URI</code>.
          </p>
        )}
        <ul className="divide-y border-t text-sm">
          {lines.map((line) => {
            const Icon = line.channel === "instagram" ? Instagram : Facebook;
            return (
              <li key={line.channel} className="py-3 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 font-medium">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    {line.label}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 break-words",
                      line.state === "connected" && "text-green-600",
                      line.state === "reconnect" && "text-destructive",
                      line.state === "none" && "text-muted-foreground",
                    )}
                  >
                    {line.text}
                  </span>
                </div>
                {line.note && <p className="mt-1 text-xs text-muted-foreground">{line.note}</p>}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
