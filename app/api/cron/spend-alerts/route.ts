import { withCronAuth } from "@/lib/cron/auth";
import { runSpendAlerts } from "@/lib/support/spend-alerts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Daily: emails the alert recipients when this month's spend crosses SPEND_ALERT_TOTAL_USD or SPEND_ALERT_ORGANIZATION_USD (once per month per threshold per organization; lib/support/spend-alerts.ts). */
export const GET = withCronAuth(async () => runSpendAlerts());
