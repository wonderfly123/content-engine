"use client";

import Link from "next/link";
import { MessagesSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LightMetrics } from "@/components/organic/light-metrics";
import { PipelineBoard } from "@/components/organic/pipeline-board";
import { useBrandStore, useChatsEnabled } from "@/lib/stores/brand-store";

export default function OrganicSocialPage() {
  const brand = useBrandStore((s) => s.active);
  const brandsLoaded = useBrandStore((s) => s.loaded);
  const chatsOn = useChatsEnabled();
  const brandId = typeof brand?.id === "string" && /^[0-9a-f-]{36}$/i.test(brand.id) ? brand.id : undefined;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-3">
          <h2 className="text-2xl font-semibold tracking-tight">Organic social</h2>
          <Tabs value="meta">
            <TabsList aria-label="Platform">
              <TabsTrigger value="meta">Meta</TabsTrigger>
              <TabsTrigger value="tiktok" disabled className="gap-1.5">
                TikTok
                <span className="text-xs font-normal text-muted-foreground">soon</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        {chatsOn && (
          <Button asChild>
            <Link href="/chats">
              <MessagesSquare className="mr-2 h-4 w-4" aria-hidden="true" />
              New video in Chats
            </Link>
          </Button>
        )}
      </div>

      {!brand && !brandsLoaded ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : !brandId || !brand ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{brand ? "Brand not synced" : "No active brand"}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              {brand
                ? "This brand isn't linked to database records yet, so there's nothing to show."
                : "Pick a brand in the sidebar switcher."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          <LightMetrics brandId={brandId} />
          <section aria-label="Content pipeline" className="space-y-3 rounded-lg border bg-card p-4">
            <h3 className="text-sm font-semibold">{brand.name} organic pipeline</h3>
            <PipelineBoard brandId={brandId} brandSlug={brand.slug} />
          </section>
        </>
      )}
    </div>
  );
}
