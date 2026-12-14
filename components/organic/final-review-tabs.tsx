import Link from "next/link";
import { CalendarRange } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Videos | Plan | Not planned tabs (with a "See plan" button on the right) under the Final review title (the count shows on Not planned when a page knows it). Links, so each tab is its own page and `?cut=` deep links keep working. */
export function FinalReviewTabs({ active, unplannedCount }: { active: "videos" | "plan" | "unplanned"; unplannedCount?: number }) {
  const tabs = [
    { key: "videos", label: "Videos", href: "/instagram/final" },
    { key: "plan", label: "Plan", href: "/instagram/plan" },
    { key: "unplanned", label: "Not planned", href: "/instagram/unplanned" },
  ] as const;
  return (
    <nav aria-label="Final review" className="mt-3 flex items-center gap-4 border-b">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === active ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-1 pb-2 text-sm",
            t.key === active ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}{t.key === "unplanned" && unplannedCount !== undefined && ` (${unplannedCount})`}
        </Link>
      ))}
      {/* The obvious way to the Posting plan from any tab; the Plan tab itself is the same page. */}
      {active !== "plan" && (
        <Button asChild variant="outline" size="sm" className="mb-1.5 ml-auto h-8">
          <Link href="/instagram/plan">
            <CalendarRange className="mr-1.5 h-4 w-4" aria-hidden="true" />See plan
          </Link>
        </Button>
      )}
    </nav>
  );
}
