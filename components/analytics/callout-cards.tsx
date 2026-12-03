"use client";

import { ThumbsUp, AlertTriangle } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { AnalyticsTile } from "@/components/analytics/tile-grid";

/** The two insight cards, one tile each for the layout grid. */
export function calloutTiles(whatWorks?: string[], whatToAvoid?: string[]): AnalyticsTile[] {
  return [
    { id: "insight-working", node: <WorkingCard whatWorks={whatWorks} /> },
    { id: "insight-avoid", node: <AvoidCard whatToAvoid={whatToAvoid} /> },
  ];
}

function WorkingCard({ whatWorks }: { whatWorks?: string[] }) {
  return (
    <Card className="h-full overflow-auto">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ThumbsUp className="h-4 w-4 text-emerald-600" />
          What&apos;s working
        </CardTitle>
        <CardDescription>Computed nightly from your analytics.</CardDescription>
      </CardHeader>
      <CardContent>
        {whatWorks && whatWorks.length > 0 ? (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {whatWorks.slice(0, 3).map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Not enough data yet.</p>
        )}
      </CardContent>
    </Card>
  );
}

function AvoidCard({ whatToAvoid }: { whatToAvoid?: string[] }) {
  return (
    <Card className="h-full overflow-auto">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          Patterns to avoid
        </CardTitle>
        <CardDescription>Computed nightly from your analytics.</CardDescription>
      </CardHeader>
      <CardContent>
        {whatToAvoid && whatToAvoid.length > 0 ? (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {whatToAvoid.slice(0, 3).map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Not enough data yet.</p>
        )}
      </CardContent>
    </Card>
  );
}
