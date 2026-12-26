import { Card, CardContent } from "@/components/ui/card";

/** Why replies cannot go out for this brand right now. */
export function BlockerNotice({ blocker }: { blocker: string }) {
  return (
    <Card className="bg-muted/40 py-3 shadow-none">
      <CardContent className="text-sm">{blocker}</CardContent>
    </Card>
  );
}
