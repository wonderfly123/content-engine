import { Suspense } from "react";
import { PlanView } from "@/components/organic/plan/plan-view";

// A static route, so it wins over /instagram/[stage]. `?cut=<ref>` selects that planned post.
export default function PlanPage() {
  return (
    <Suspense fallback={null}>
      <PlanView />
    </Suspense>
  );
}
