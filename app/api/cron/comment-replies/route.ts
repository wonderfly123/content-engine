/** Every minute: posts due comment replies and reads waiting comments (lib/comment-replies/process.ts). */
import { processCommentReplies } from "@/lib/comment-replies/process";
import { withCronAuth } from "@/lib/cron/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = withCronAuth(() => processCommentReplies({ deadlineMs: 40_000 }));
