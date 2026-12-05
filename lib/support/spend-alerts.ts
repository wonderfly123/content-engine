/**
 * Spend alerts (the daily cron /api/cron/spend-alerts). Two optional thresholds, in US dollars, read from the environment:
 *
 *   SPEND_ALERT_TOTAL_USD         this month's grand total on the Spend page's "By organization" table
 *   SPEND_ALERT_ORGANIZATION_USD  any single organization's total there
 *
 * Unset, blank, not a number or not above zero: that alert is off. When a figure reaches its threshold, one email goes to
 * the alert recipients (ALERT_EMAIL_TO, through the existing alert mailer). Each alert goes at most once per month per
 * threshold per organization: it is recorded in spend_alerts_sent BEFORE the email is sent, and the record is removed if
 * the email could not go (SMTP not configured, mail server down) so the next run tries again.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { sendAlertEmail, type AlertEmail, type AlertResult } from "@/lib/mail/alert-mail";
import { currentMonth, monthRange, organizationSpend, type OrganizationSpend } from "./spend";

type Env = Record<string, string | undefined>;
export type AlertKind = "total" | "organization";

export interface AlertThresholds {
  totalUsd: number | null;
  organizationUsd: number | null;
}

function amountFrom(raw: string | undefined): number | null {
  const text = raw?.trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function alertThresholds(env: Env = process.env): AlertThresholds {
  return { totalUsd: amountFrom(env.SPEND_ALERT_TOTAL_USD), organizationUsd: amountFrom(env.SPEND_ALERT_ORGANIZATION_USD) };
}

/** Writes the record that this alert is being sent. False when it was already recorded for the month. */
export async function claimAlert(month: string, kind: AlertKind, scope: string, thresholdUsd: number, amountUsd: number): Promise<boolean> {
  const rows = await db
    .insert(schema.spendAlertsSent)
    .values({ month: monthRange(month).firstDay, kind, scope, thresholdUsd: thresholdUsd.toFixed(2), amountUsd: amountUsd.toFixed(2) })
    .onConflictDoNothing()
    .returning({ id: schema.spendAlertsSent.id });
  return rows.length > 0;
}

export async function releaseAlert(month: string, kind: AlertKind, scope: string): Promise<void> {
  const t = schema.spendAlertsSent;
  await db.delete(t).where(and(eq(t.month, monthRange(month).firstDay), eq(t.kind, kind), eq(t.scope, scope)));
}

export interface SpendAlertDeps {
  now?: Date;
  env?: Env;
  spend?: (month: string) => Promise<OrganizationSpend>;
  claim?: (month: string, kind: AlertKind, scope: string, thresholdUsd: number, amountUsd: number) => Promise<boolean>;
  release?: (month: string, kind: AlertKind, scope: string) => Promise<void>;
  send?: (m: AlertEmail) => Promise<AlertResult>;
}

export interface SpendAlertRun {
  month: string;
  /** "total" or "organization:<id>" for each email that went. */
  sent: string[];
  /** Alerts that were due but whose email could not go, with the reason (they are tried again on the next run). */
  unsent: Array<{ alert: string; reason: string }>;
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** Checks this month's spend against the thresholds and emails what has newly crossed. */
export async function runSpendAlerts(deps: SpendAlertDeps = {}): Promise<SpendAlertRun> {
  const month = currentMonth(deps.now);
  const out: SpendAlertRun = { month, sent: [], unsent: [] };
  const limits = alertThresholds(deps.env ?? process.env);
  if (limits.totalUsd === null && limits.organizationUsd === null) return out;

  const spend = await (deps.spend ?? organizationSpend)(month);
  const claim = deps.claim ?? claimAlert;
  const release = deps.release ?? releaseAlert;
  const send = deps.send ?? ((m: AlertEmail) => sendAlertEmail(m));

  const due: Array<{ alert: string; kind: AlertKind; scope: string; threshold: number; amount: number; mail: AlertEmail }> = [];
  if (limits.totalUsd !== null && spend.totals.totalUsd >= limits.totalUsd) {
    due.push({
      alert: "total",
      kind: "total",
      scope: "all",
      threshold: limits.totalUsd,
      amount: spend.totals.totalUsd,
      mail: {
        subject: `[Nekter] Spend alert: this month's total reached ${usd(spend.totals.totalUsd)}`,
        lines: [
          `Spend for ${month} across all organizations is ${usd(spend.totals.totalUsd)}, over the alert amount of ${usd(limits.totalUsd)}.`,
          `AI on Nekter's key ${usd(spend.totals.aiUsd)}, storage ${usd(spend.totals.storageUsd)}, cloud editor ${usd(spend.totals.editorUsd)}.`,
          "These are the app's own figures, not the providers' bills.",
        ],
        link: "/support/spend",
      },
    });
  }
  if (limits.organizationUsd !== null) {
    for (const r of spend.rows) {
      if (r.totalUsd < limits.organizationUsd) continue;
      due.push({
        alert: `organization:${r.workspaceId}`,
        kind: "organization",
        scope: r.workspaceId,
        threshold: limits.organizationUsd,
        amount: r.totalUsd,
        mail: {
          subject: `[Nekter] Spend alert: ${r.name} reached ${usd(r.totalUsd)} this month`,
          lines: [
            `Spend for ${month} by ${r.name} is ${usd(r.totalUsd)}, over the alert amount of ${usd(limits.organizationUsd)} for one organization.`,
            `AI on Nekter's key ${usd(r.aiUsd)}, storage ${usd(r.storageUsd)}, cloud editor ${usd(r.editorUsd)}.`,
            "These are the app's own figures, not the providers' bills.",
          ],
          link: "/support/spend",
        },
      });
    }
  }

  for (const d of due) {
    if (!(await claim(month, d.kind, d.scope, d.threshold, d.amount))) continue;
    const result = await send(d.mail);
    if (result.sent) out.sent.push(d.alert);
    else {
      await release(month, d.kind, d.scope);
      out.unsent.push({ alert: d.alert, reason: result.reason });
    }
  }
  return out;
}
