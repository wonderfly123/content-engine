import { UnplannedView } from "@/components/organic/plan/unplanned-view";

// A static route, so it wins over /instagram/[stage] and "unplanned" is never read as a stage.
export default function UnplannedPage() {
  return <UnplannedView />;
}
