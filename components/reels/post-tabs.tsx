"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { PostTab } from "@/lib/reels/post-summary";

const LABELS: Record<PostTab, string> = { post: "Post", caption: "Caption", people: "People", changes: "Changes" };

/**
 * Final review's and the Plan panel's three tabs: Post (where it goes, the time), Caption and People.
 * A tab given no content (null) is left out, e.g. Caption and People on a Story. A tab in `problems` gets a dot.
 */
export function PostTabs({
  tab, onTab, post, caption, people, changes, problems = {}, className,
}: {
  tab: PostTab;
  onTab: (tab: PostTab) => void;
  post: React.ReactNode;
  caption?: React.ReactNode | null;
  people?: React.ReactNode | null;
  /** Send back to the editor and Delete. */
  changes?: React.ReactNode | null;
  problems?: Partial<Record<PostTab, boolean>>;
  className?: string;
}) {
  const panes: [PostTab, React.ReactNode][] = [["post", post]];
  if (caption) panes.push(["caption", caption]);
  if (people) panes.push(["people", people]);
  if (changes) panes.push(["changes", changes]);
  // A hidden tab that was open (e.g. Caption after switching to Story) falls back to Post.
  const value = panes.some(([key]) => key === tab) ? tab : "post";
  return (
    <Tabs value={value} onValueChange={(v) => onTab(v as PostTab)} className={cn("min-w-0", className)}>
      <TabsList className="w-full">
        {panes.map(([key]) => (
          <TabsTrigger key={key} value={key}>
            {LABELS[key]}
            {problems[key] && (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-destructive" aria-hidden="true" />
                <span className="sr-only"> (needs attention)</span>
              </>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
      {panes.map(([key, content]) => (
        <TabsContent key={key} value={key} forceMount className="flex flex-col gap-3 pt-1 data-[state=inactive]:hidden">{content}</TabsContent>
      ))}
    </Tabs>
  );
}

/** The summary line and the actions under the tabs. */
export function PostSummary({ line, children }: { line: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground" aria-live="polite">{line}</p>
      {children}
    </div>
  );
}
