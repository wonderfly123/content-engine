"use client";

import { Check, ExternalLink, Facebook, Instagram } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { startMetaSignIn } from "@/lib/connections/meta-connect";

interface ChannelConnectCardProps {
  channel: "instagram" | "facebook";
  brandId: string;
  connected: boolean;
  /** Public Meta App ID, exposed via NEXT_PUBLIC_META_APP_ID env. */
  appId?: string;
  /** Redirect URI registered with Meta. */
  redirectUri?: string;
  /** The Meta permissions to ask for, worked out on the server for the brand's organization. */
  scopes: string[];
}

export function ChannelConnectCard({
  channel,
  brandId,
  connected,
  appId,
  redirectUri,
  scopes,
}: ChannelConnectCardProps) {
  const Icon = channel === "instagram" ? Instagram : Facebook;
  const label = channel === "instagram" ? "Instagram" : "Facebook";

  const canConnect = Boolean(appId && redirectUri);

  const connect = () => {
    if (appId && redirectUri) startMetaSignIn({ brandId, appId, redirectUri, scopes });
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="h-5 w-5" aria-hidden="true" />
          {label}
        </CardTitle>
        {connected && (
          <span className="flex items-center gap-1 text-xs font-medium text-green-600">
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            Connected
          </span>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          {channel === "instagram"
            ? "Connect an Instagram Business or Creator account linked to a Facebook Page."
            : "Connect a Facebook Page you manage."}
        </p>
        {canConnect ? (
          <Button variant={connected ? "outline" : "default"} size="sm" onClick={connect}>
            {connected ? "Reconnect" : "Connect"}
            <ExternalLink className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            Meta OAuth is not configured. Set <code>NEXT_PUBLIC_META_APP_ID</code> and{" "}
            <code>META_OAUTH_REDIRECT_URI</code>.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
