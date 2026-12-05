-- Spend (Nekter Support > Spend). Hand-written to match `serviceCosts` and `spendAlertsSent` in lib/db/schema-support.ts.
-- Additive: two new tables. Safe to run again. Applied to production 2026-12-05.
--
-- service_costs: what a service cost in a month. `month` is the first day of the month. Rows typed in by Nekter Support
-- have source 'entered'. One row per month and service.
-- spend_alerts_sent: which spend alert emails already went (kind 'total' with scope 'all', or kind 'organization' with the
-- organization's id as scope), so each goes at most once per month.

CREATE TABLE IF NOT EXISTS "service_costs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "month" date NOT NULL,
  "service" text NOT NULL,
  "amount_usd" numeric(12, 2) NOT NULL,
  "source" text NOT NULL,
  "note" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "service_costs_month_service_key" UNIQUE ("month", "service"),
  CONSTRAINT "service_costs_source_check" CHECK ("source" in ('measured', 'entered'))
);

CREATE TABLE IF NOT EXISTS "spend_alerts_sent" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "month" date NOT NULL,
  "kind" text NOT NULL,
  "scope" text NOT NULL,
  "threshold_usd" numeric(12, 2) NOT NULL,
  "amount_usd" numeric(12, 2) NOT NULL,
  "sent_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "spend_alerts_sent_month_kind_scope_key" UNIQUE ("month", "kind", "scope"),
  CONSTRAINT "spend_alerts_sent_kind_check" CHECK ("kind" in ('total', 'organization'))
);

-- Same as every other public table: RLS on with no policies, so only the server's connection reads them.
ALTER TABLE "service_costs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "spend_alerts_sent" ENABLE ROW LEVEL SECURITY;
