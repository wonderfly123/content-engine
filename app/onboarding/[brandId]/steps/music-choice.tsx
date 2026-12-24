"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, Loader2, Music, Upload, VolumeX } from "lucide-react";
import { FreeMusicList } from "@/components/music/free-music-list";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadTracks, musicQueryKey, uploadTrack } from "@/lib/music/upload-client";

/**
 * How the editor gets music: the organization's Epidemic Sound account, the brand's own uploads, or
 * none. Nothing is stored for the choice itself; it follows from what is connected and uploaded.
 */
export function MusicChoice({ brandId, epidemicConnected }: { brandId: string; epidemicConnected: boolean }) {
  const router = useRouter();
  const qc = useQueryClient();
  const queryKey = musicQueryKey(brandId);
  const { data } = useQuery({ queryKey, queryFn: () => loadTracks(brandId) });
  const count = data?.length ?? 0;
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  // Epidemic Sound is connected in another tab: look again when they come back.
  useEffect(() => {
    if (epidemicConnected) return;
    const refresh = () => router.refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [epidemicConnected, router]);

  const upload = async (files: File[]) => {
    setErrors([]);
    for (const file of files) {
      setUploading(file.name);
      try {
        await uploadTrack(brandId, file);
      } catch (e) {
        setErrors((old) => [...old, (e as Error).message]);
      }
    }
    setUploading(null);
    await qc.invalidateQueries({ queryKey });
  };

  return (
    <section className="space-y-3">
      <header>
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <Music className="h-5 w-5" aria-hidden="true" />
          Music for your videos
        </h2>
        <p className="text-sm text-muted-foreground">Pick how the editor gets music. You can change this any time in Settings.</p>
      </header>
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Connect Epidemic Sound</CardTitle>
            <CardDescription>Have an Epidemic Sound subscription? Connect it and the editor searches your account for music.</CardDescription>
          </CardHeader>
          <CardContent>
            {epidemicConnected ? (
              <p className="inline-flex items-center gap-1 text-sm font-medium text-green-700">
                <Check className="h-4 w-4" aria-hidden="true" />
                Connected
              </p>
            ) : (
              <a
                href={`/settings?brandId=${encodeURIComponent(brandId)}&tab=ai-keys`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
              >
                Connect in Settings
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Upload your own tracks</CardTitle>
            <CardDescription>Upload only music you have the rights to use.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <input
              ref={input}
              type="file"
              accept="audio/*,.mp3,.m4a,.aac,.wav"
              multiple
              className="hidden"
              onChange={(e) => {
                void upload(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <Button variant="outline" disabled={uploading !== null} onClick={() => input.current?.click()}>
              {uploading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="mr-1.5 h-4 w-4" aria-hidden="true" />}
              {uploading ? "Uploading…" : "Upload"}
            </Button>
            {uploading && <p className="truncate text-sm text-muted-foreground">Uploading {uploading}…</p>}
            {errors.map((message, i) => (
              <p key={i} role="alert" className="text-sm text-destructive">
                {message}
              </p>
            ))}
            {count > 0 && (
              <p className="inline-flex items-center gap-1 text-sm font-medium text-green-700">
                <Check className="h-4 w-4" aria-hidden="true" />
                {count === 1 ? "1 track in your library" : `${count} tracks in your library`}
              </p>
            )}
            <FreeMusicList />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <VolumeX className="h-4 w-4" aria-hidden="true" />
              No music for now
            </CardTitle>
            <CardDescription>Your videos are made without music. Add a sound in Instagram when you post.</CardDescription>
          </CardHeader>
          {!epidemicConnected && count === 0 && (
            <CardContent>
              <p className="text-sm font-medium">This is the default</p>
            </CardContent>
          )}
        </Card>
      </div>
    </section>
  );
}
