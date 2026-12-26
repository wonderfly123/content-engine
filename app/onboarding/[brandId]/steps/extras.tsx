import { ChannelConnectCard } from "@/components/onboarding/channel-connect-card";
import { FinishButton } from "./finish-button";
import { MusicChoice } from "./music-choice";

interface ExtrasProps {
  brandId: string;
  instagramConnected: boolean;
  epidemicConnected: boolean;
  justConnected: boolean;
  appId?: string;
  redirectUri?: string;
  scopes: string[];
}

/**
 * Step 6, all optional: choose how the editor gets music and connect Instagram (the existing Meta sign-in;
 * when it is not set up for this site the card says so and the step can still be skipped).
 */
export function Extras({ brandId, instagramConnected, epidemicConnected, justConnected, appId, redirectUri, scopes }: ExtrasProps) {
  return (
    <div className="space-y-4">
      <MusicChoice brandId={brandId} epidemicConnected={epidemicConnected} />
      <header className="pt-4">
        <h2 className="text-xl font-semibold">One optional extra</h2>
        <p className="text-sm text-muted-foreground">It can wait. You&apos;ll find it in Settings any time.</p>
      </header>
      {justConnected && instagramConnected && <p className="text-sm text-green-700">Instagram is connected.</p>}
      <ChannelConnectCard brandId={brandId} connected={instagramConnected} appId={appId} redirectUri={redirectUri} scopes={scopes} />
      <div className="flex justify-end gap-2">
        <FinishButton brandId={brandId} label="Continue" />
      </div>
    </div>
  );
}
