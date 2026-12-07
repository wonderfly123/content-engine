import { Suspense } from "react";
import { ScheduledView } from "@/components/organic/scheduled-view";

// A static route, so it wins over /instagram/[stage]. `?post=<postId>` opens that scheduled post.
export default function ScheduledPage() {
  return (
    <Suspense fallback={null}>
      <ScheduledView />
    </Suspense>
  );
}
