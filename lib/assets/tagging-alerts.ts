/**
 * Emails the owner about uploads whose tagging failed or whose pictures could not be made, as ONE digest per brand and at
 * most one every 10 minutes. No table or column is added; the state lives on the assets themselves:
 *
 *   - candidates: the brand's assets with describe_status = 'failed', created in the last 3 days, whose ai_json has no `alertedAt`
 *   - throttle:   if any asset of the brand has an `alertedAt` within the last 10 minutes, nothing is sent now
 *   - claim:      the digest's assets get `ai_json.alertedAt` BEFORE the email is sent (so two failures at once send one email);
 *                 if the email could not be sent (not configured, SMTP down) the marks are removed again
 *
 * Limits: a failure that happens inside a throttle window waits for the next failure (or the next batch report) of that
 * brand to be emailed, so the last failure of a quiet period can go unmailed; it is always on the dashboard alerts list.
 * The 3-day bound keeps old failures from flooding the first digest. Failures with no recorded time are judged by created_at.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { appLink, sendAlertEmail, type AlertResult } from "@/lib/mail/alert-mail";

const { assets, brands, assetEvents } = schema;

export const DIGEST_WINDOW_MS = 10 * 60_000;
export const CANDIDATE_DAYS = 3;
export const MAX_LISTED = 20;

export interface FailedAsset {
  id: string;
  fileName: string;
  kind: string;
  event: string | null;
  error: string;
}

/** True when the last alert is old enough (or there was none) for another email. Pure. */
export const throttleOpen = (lastAlertedAt: Date | null, now: Date, windowMs = DIGEST_WINDOW_MS): boolean => !lastAlertedAt || now.getTime() - lastAlertedAt.getTime() >= windowMs;

const fileNameOf = (sourcePath: string | null, label: string): string => (sourcePath ? (sourcePath.split("/").pop() ?? label) : label);

/** The email's subject and lines for a brand's failures. Pure. */
export function digestEmail(brandName: string, failed: readonly FailedAsset[], total: number): { subject: string; lines: string[]; link: string } {
  const shown = failed.slice(0, MAX_LISTED);
  return {
    subject: `[Nekter] ${total} ${total === 1 ? "upload" : "uploads"} not tagged: ${brandName}`,
    lines: [
      `Brand: ${brandName}`,
      `${total} ${total === 1 ? "asset was" : "assets were"} filed but could not be tagged (or had no picture made).`,
      "",
      ...shown.map((f) => `- ${f.fileName} (${f.kind}${f.event ? `, ${f.event}` : ""}): ${f.error} ${appLink(`/assets/${f.id}`)}`),
      ...(total > shown.length ? [`...and ${total - shown.length} more.`] : []),
      "",
      'Open an asset and use "Tag again" once the cause is fixed.',
    ],
    link: "/assets",
  };
}

export interface DigestDeps {
  now?: Date;
  send?: typeof sendAlertEmail;
}

/** Sends the brand's pending failures as one email unless one went in the last 10 minutes. Never throws. */
export async function sendTaggingDigest(brandId: string, deps: DigestDeps = {}): Promise<AlertResult | { sent: false; reason: string }> {
  try {
    const now = deps.now ?? new Date();
    const [last] = await db
      .select({ at: sql<string | null>`max((${assets.aiJson}->>'alertedAt')::timestamptz)` })
      .from(assets)
      .where(and(eq(assets.brandId, brandId), gte(sql`(${assets.aiJson}->>'alertedAt')::timestamptz`, new Date(now.getTime() - DIGEST_WINDOW_MS))));
    if (!throttleOpen(last?.at ? new Date(last.at) : null, now)) return { sent: false, reason: "An alert for this brand went out in the last 10 minutes." };

    const since = new Date(now.getTime() - CANDIDATE_DAYS * 86_400_000);
    const rows = await db
      .select({ id: assets.id, kind: assets.kind, label: assets.label, sourcePath: assets.sourcePath, error: assets.describeError, event: assetEvents.name })
      .from(assets)
      .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .where(and(eq(assets.brandId, brandId), eq(assets.describeStatus, "failed"), gte(assets.createdAt, since), sql`${assets.aiJson}->>'alertedAt' IS NULL`))
      .orderBy(assets.createdAt)
      .limit(500);
    if (rows.length === 0) return { sent: false, reason: "Nothing new to report." };

    const ids = rows.map((r) => r.id);
    const mark = sql`jsonb_build_object('alertedAt', ${now.toISOString()}::text)`;
    const claim = () =>
      db.update(assets).set({ aiJson: sql`coalesce(${assets.aiJson}, '{"v":1,"model":"none","inputTokens":0,"outputTokens":0,"costUsd":0,"looked":"photo"}'::jsonb) || ${mark}` }).where(sql`${assets.id} IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    await claim();

    const [brand] = await db.select({ name: brands.name }).from(brands).where(eq(brands.id, brandId)).limit(1);
    const mail = digestEmail(
      brand?.name ?? "a brand",
      rows.map((r) => ({ id: r.id, fileName: fileNameOf(r.sourcePath, r.label), kind: r.kind, event: r.event, error: r.error ?? "Tagging failed." })),
      rows.length,
    );
    const result = await (deps.send ?? sendAlertEmail)(mail);
    if (!result.sent) {
      // Not sent (not configured, SMTP down): take the marks back so a later failure includes these.
      await db.update(assets).set({ aiJson: sql`CASE WHEN ${assets.aiJson}->>'model' = 'none' THEN NULL ELSE ${assets.aiJson} - 'alertedAt' END` }).where(sql`${assets.id} IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    }
    return result;
  } catch (err) {
    console.warn(`[tagging-alerts] digest failed (${(err as Error).name})`);
    return { sent: false, reason: "The digest could not be built." };
  }
}
