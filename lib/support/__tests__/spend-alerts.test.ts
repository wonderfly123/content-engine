import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableNames, type TestDb } from "@/app/api/__tests__/separation/world";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

import * as schema from "@/lib/db/schema";
import type { AlertEmail } from "@/lib/mail/alert-mail";
import { alertThresholds, claimAlert, releaseAlert, runSpendAlerts, type SpendAlertDeps } from "../spend-alerts";
import type { OrganizationSpend } from "../spend";

const ORG_A = "00000000-0000-4000-8000-0000000000a1";
const ORG_B = "00000000-0000-4000-8000-0000000000b1";

function spendOf(month: string, orgs: Record<string, number>): OrganizationSpend {
  const rows = Object.entries(orgs).map(([id, totalUsd]) => ({ workspaceId: id, name: `Org ${id.slice(-2)}`, aiUsd: totalUsd, aiCalls: 1, storageBytes: 0, storageGb: 0, storageUsd: 0, editorUsd: 0, totalUsd }));
  const total = Object.values(orgs).reduce((a, b) => a + b, 0);
  return { month, rows, totals: { aiUsd: total, aiCalls: rows.length, storageBytes: 0, storageGb: 0, storageUsd: 0, editorUsd: 0, totalUsd: total } };
}

/** A fake world: a spend figure, an in-memory record of what was sent, and a mailer that remembers the mails. */
function world(orgs: Record<string, number>) {
  const claimed = new Set<string>();
  const mails: AlertEmail[] = [];
  const state = { orgs, sendOk: true };
  const deps = (now: string, env: Record<string, string | undefined>): SpendAlertDeps => ({
    now: new Date(now),
    env,
    spend: async (month) => spendOf(month, state.orgs),
    claim: async (month, kind, scope) => {
      const key = `${month}|${kind}|${scope}`;
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    },
    release: async (month, kind, scope) => void claimed.delete(`${month}|${kind}|${scope}`),
    send: async (m) => {
      if (!state.sendOk) return { sent: false, reason: "SMTP is not configured." };
      mails.push(m);
      return { sent: true };
    },
  });
  return { state, mails, deps };
}

describe("alertThresholds", () => {
  it("reads two numbers; unset, blank, not a number or not above zero means that alert is off", () => {
    expect(alertThresholds({})).toEqual({ totalUsd: null, organizationUsd: null });
    expect(alertThresholds({ SPEND_ALERT_TOTAL_USD: "50", SPEND_ALERT_ORGANIZATION_USD: " 12.5 " })).toEqual({ totalUsd: 50, organizationUsd: 12.5 });
    expect(alertThresholds({ SPEND_ALERT_TOTAL_USD: "", SPEND_ALERT_ORGANIZATION_USD: "lots" })).toEqual({ totalUsd: null, organizationUsd: null });
    expect(alertThresholds({ SPEND_ALERT_TOTAL_USD: "0", SPEND_ALERT_ORGANIZATION_USD: "-5" })).toEqual({ totalUsd: null, organizationUsd: null });
    expect(alertThresholds({ SPEND_ALERT_TOTAL_USD: "Infinity" })).toEqual({ totalUsd: null, organizationUsd: null });
  });
});

describe("runSpendAlerts", () => {
  const ENV = { SPEND_ALERT_TOTAL_USD: "100", SPEND_ALERT_ORGANIZATION_USD: "40" };

  it("sends nothing while everything is under its threshold", async () => {
    const w = world({ [ORG_A]: 39.99, [ORG_B]: 30 });
    const out = await runSpendAlerts(w.deps("2026-12-10T06:00:00Z", ENV));
    expect(w.mails).toHaveLength(0);
    expect(out).toMatchObject({ month: "2026-12", sent: [] });
  });

  it("sends one email when the total crosses, and none the second time in the same month", async () => {
    const w = world({ [ORG_A]: 39, [ORG_B]: 39 });
    w.state.orgs = { [ORG_A]: 39, [ORG_B]: 39, "00000000-0000-4000-8000-0000000000c1": 39 };
    const first = await runSpendAlerts(w.deps("2026-12-10T06:00:00Z", ENV));
    expect(w.mails).toHaveLength(1);
    expect(w.mails[0].subject).toMatch(/total/i);
    expect(w.mails[0].subject).not.toMatch(/workspace|admin|staff/i);
    expect(w.mails[0].lines.join("\n")).toContain("$117.00");
    expect(w.mails[0].link).toBe("/support/spend");
    expect(first.sent).toEqual(["total"]);
    const second = await runSpendAlerts(w.deps("2026-12-11T06:00:00Z", ENV));
    expect(w.mails).toHaveLength(1);
    expect(second.sent).toEqual([]);
  });

  it("sends one email per organization over its threshold, once each", async () => {
    const w = world({ [ORG_A]: 40, [ORG_B]: 10 });
    await runSpendAlerts(w.deps("2026-12-10T06:00:00Z", ENV));
    expect(w.mails).toHaveLength(1);
    expect(w.mails[0].subject).toContain("Org a1");
    w.state.orgs = { [ORG_A]: 45, [ORG_B]: 41 };
    const out = await runSpendAlerts(w.deps("2026-12-12T06:00:00Z", ENV));
    // A was already alerted; B crosses now. The total (86) is still under 100.
    expect(w.mails).toHaveLength(2);
    expect(w.mails[1].subject).toContain("Org b1");
    expect(out.sent).toEqual([`organization:${ORG_B}`]);
  });

  it("sends again the next month", async () => {
    const w = world({ [ORG_A]: 120 });
    await runSpendAlerts(w.deps("2026-12-31T23:00:00Z", ENV));
    expect(w.mails).toHaveLength(2); // total and organization
    await runSpendAlerts(w.deps("2026-12-31T23:30:00Z", ENV));
    expect(w.mails).toHaveLength(2);
    const out = await runSpendAlerts(w.deps("2027-01-01T00:00:00Z", ENV));
    expect(out.month).toBe("2027-01");
    expect(w.mails).toHaveLength(4);
  });

  it("sends nothing when the thresholds are unset or invalid, however high the spend", async () => {
    const w = world({ [ORG_A]: 100000 });
    await runSpendAlerts(w.deps("2026-12-10T06:00:00Z", {}));
    await runSpendAlerts(w.deps("2026-12-10T06:00:00Z", { SPEND_ALERT_TOTAL_USD: "abc", SPEND_ALERT_ORGANIZATION_USD: "" }));
    expect(w.mails).toHaveLength(0);
  });

  it("turns each alert off on its own", async () => {
    const w = world({ [ORG_A]: 500 });
    await runSpendAlerts(w.deps("2026-12-10T06:00:00Z", { SPEND_ALERT_TOTAL_USD: "100" }));
    expect(w.mails.map((m) => m.subject).join()).toMatch(/total/i);
    expect(w.mails).toHaveLength(1);
    const w2 = world({ [ORG_A]: 500 });
    await runSpendAlerts(w2.deps("2026-12-10T06:00:00Z", { SPEND_ALERT_ORGANIZATION_USD: "100" }));
    expect(w2.mails).toHaveLength(1);
    expect(w2.mails[0].subject).toContain("Org a1");
  });

  it("does not mark an alert as sent when the email could not go, so the next run tries again", async () => {
    const w = world({ [ORG_A]: 500 });
    w.state.sendOk = false;
    const failed = await runSpendAlerts(w.deps("2026-12-10T06:00:00Z", { SPEND_ALERT_TOTAL_USD: "100" }));
    expect(failed.sent).toEqual([]);
    expect(failed.unsent).toEqual([{ alert: "total", reason: "SMTP is not configured." }]);
    w.state.sendOk = true;
    await runSpendAlerts(w.deps("2026-12-11T06:00:00Z", { SPEND_ALERT_TOTAL_USD: "100" }));
    expect(w.mails).toHaveLength(1);
  });
});

describe("the record of what was sent (spend_alerts_sent)", () => {
  let db: TestDb;
  beforeEach(async () => {
    db = (await import("@/lib/db")).db as unknown as TestDb;
    const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
    await db.execute(sql.raw(`truncate table ${names} cascade`));
  });

  it("claims a month, kind and scope once, and lets go of it again", async () => {
    expect(await claimAlert("2026-12", "total", "all", 100, 120)).toBe(true);
    expect(await claimAlert("2026-12", "total", "all", 100, 130)).toBe(false);
    expect(await claimAlert("2026-12", "organization", ORG_A, 40, 50)).toBe(true);
    expect(await claimAlert("2027-01", "total", "all", 100, 120)).toBe(true);
    await releaseAlert("2026-12", "total", "all");
    expect(await claimAlert("2026-12", "total", "all", 100, 120)).toBe(true);
    const rows = await db.select().from(schema.spendAlertsSent);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.kind === "organization")).toMatchObject({ month: "2026-12-01", scope: ORG_A, thresholdUsd: "40.00", amountUsd: "50.00" });
  });
});
