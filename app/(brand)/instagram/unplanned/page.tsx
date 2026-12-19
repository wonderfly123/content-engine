import { redirect } from "next/navigation";

// Kept so old links work: the cuts with no plan are now the strip on the Plan page. A static route, so "unplanned" is never read as a [stage].
export default function UnplannedPage() {
  redirect("/instagram/plan");
}
