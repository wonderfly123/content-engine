import { AlertTriangle, Info, MessageCircle, PlugZap, RotateCw, XCircle } from "lucide-react";
import { isProblem } from "@/lib/alerts/kinds";

/** The icon for an alert; an unknown kind gets a plain one. */
export function alertIcon(kind: string) {
  switch (kind) {
    case "job_failed":
      return RotateCw;
    case "channel_disconnected":
      return PlugZap;
    case "post_failed":
      return XCircle;
    case "comments_waiting":
      return MessageCircle;
    default:
      return isProblem(kind) ? AlertTriangle : Info;
  }
}

/** Red is for problems only. */
export const alertIconClass = (kind: string): string =>
  isProblem(kind) ? "text-destructive" : kind === "comments_waiting" ? "text-primary" : "text-muted-foreground";
