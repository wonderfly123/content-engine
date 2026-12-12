import Link from "next/link";
import { cn } from "@/lib/utils";

/** Videos | Plan | Not planned tabs under the Final review title (the count shows on Not planned when a page knows it). Links, so each tab is its own page and `?cut=` deep links keep working. */
export function FinalReviewTabs({ active, unplannedCount }: { active: "videos" | "plan" | "unplanned"; unplannedCount?: number }) {
  const tabs = [
    { key: "videos", label: "Videos", href: "/instagram/final" },
    { key: "plan", label: "Plan", href: "/instagram/plan" },
    { key: "unplanned", label: "Not planned", href: "/instagram/unplanned" },
  ] as const;
  return (
    <nav aria-label="Final review" className="mt-3 flex gap-4 border-b">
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
    </nav>
  );
}
