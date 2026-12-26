/** Every 10 minutes: picks up recent comments the webhook never delivered (lib/comment-replies/sweep.ts). */
import { sweepComments } from "@/lib/comment-replies/sweep";
import { withCronAuth } from "@/lib/cron/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = withCronAuth(() => sweepComments({ deadlineMs: 40_000 }));
