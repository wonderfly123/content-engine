import { Megaphone } from "lucide-react";
import { EmptyState } from "@/components/empty-state";

export default function PaidPage() {
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <h2 className="text-2xl font-semibold tracking-tight">Paid</h2>
      <EmptyState
        icon={Megaphone}
        title="Coming soon"
        description="Paid campaigns and ad creative will live here."
      />
    </div>
  );
}
