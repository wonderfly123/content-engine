"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { PartyPopper } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ClaudeSetupSlides } from "@/components/settings/claude-setup-slides";
import { CopyBlock } from "@/components/settings/claude-setup-cards";
import { setupPrompt } from "@/lib/mcp/setup-prompt";
import { setupVideo } from "@/lib/onboarding/setup-video";
import { useBrandStore, type Brand } from "@/lib/stores/brand-store";

interface DoneProps {
  brand: Brand;
  appHost: string;
  skillUrl: string | null;
  videoUrl?: string;
}

/** Step 7. Walks them into Claude Code, then opens the dashboard on the new brand. */
export function Done({ brand, appHost, skillUrl, videoUrl }: DoneProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const setActive = useBrandStore((s) => s.setActive);
  const video = setupVideo(videoUrl);

  const go = () => {
    // Drop the cached brand list so the switcher loads it fresh (with this brand) instead of resetting.
    queryClient.removeQueries({ queryKey: ["brands"] });
    setActive(brand);
    router.push(`/dashboard?brand=${encodeURIComponent(brand.slug)}`);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PartyPopper className="h-5 w-5 text-primary" aria-hidden="true" />
          {brand.name} is ready
        </CardTitle>
        <CardDescription>Your editor now knows how {brand.name} sounds and which facts it may use.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <section className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
          <div className="space-y-1">
            <Badge>Last step</Badge>
            <h2 className="text-base font-semibold">Set up the Claude connector</h2>
            <p className="text-sm text-muted-foreground">This is how your videos get made. It takes about five minutes.</p>
          </div>
          {video?.kind === "file" && <video src={video.src} controls preload="metadata" className="w-full rounded-md border" />}
          {video?.kind === "embed" && (
            <div className="aspect-video w-full overflow-hidden rounded-md border">
              <iframe src={video.src} title="How to set up the Claude connector" allowFullScreen className="h-full w-full" />
            </div>
          )}
          <ol className="list-decimal space-y-5 pl-5 text-sm">
            <li className="space-y-2 pl-1">
              <p className="font-medium">Download the Claude desktop app</p>
              <Button asChild size="sm">
                <a href="https://claude.com/download" target="_blank" rel="noreferrer">
                  Download Claude
                </a>
              </Button>
              <p className="text-muted-foreground">Open it, sign in, and follow these steps.</p>
              <ClaudeSetupSlides />
            </li>
            <li className="space-y-2 pl-1">
              <p className="font-medium">Copy this message and paste it into Claude Code</p>
              <CopyBlock label="Claude Code setup message" value={setupPrompt(appHost, skillUrl)} />
              <p className="text-muted-foreground">Claude signs you in (you press Approve once in your browser) and installs the video skill. Then open a new chat and type &ldquo;make a Nekter video&rdquo;.</p>
            </li>
          </ol>
          <p className="text-xs text-muted-foreground">
            You can find this again any time under{" "}
            <Link href="/claude-code" className="underline underline-offset-2">
              Claude Code
            </Link>{" "}
            in the sidebar.
          </p>
        </section>
        <Button size="lg" variant="outline" onClick={go}>
          Go to dashboard
        </Button>
      </CardContent>
    </Card>
  );
}
