/**
 * Access requests: new people do not get an account by signing in. They are listed for Nekter Support
 * (Support > Requests), who approve or decline them.
 *
 * A person is a "newcomer" only when their stored account has no status at all, they belong to no
 * organization, and a Nekter Support account already exists (so the very first account is still set up as
 * before). A newcomer is let in only with a VERIFIED email that has an open invite or an approved request.
 * Everyone who is not a newcomer is left to `provisionUser`, unchanged.
 *
 * Emails are stored trimmed and lowercased. A newly listed address is emailed once that it is on the list;
 * the "you're in" email goes from the Support route after an approval (lib/mail/access-mail.ts).
 */
import { and, desc, eq, gte, ne, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { db, schema } from "@/lib/db";
import { sendRequestReceivedEmail } from "@/lib/mail/access-mail";
import { STATUS_KEY } from "./access";
import { hasOpenInvite, isEmailVerified, normalizeEmail } from "./invites";
import { MemberError } from "./members";
import { hasMembership, type SignedInUser, type UserAdmin } from "./provision";
import { AccessError } from "./workspace";

const { accessRequests } = schema;

export type RequestSource = "form" | "google";
export type RequestStatus = "new" | "approved" | "declined" | "joined";
export type RequestDecision = "approve" | "decline" | "reopen";
export type RequestCounts = Record<RequestStatus, number>;

export const REQUESTED_PATH = "/login?requested=1";
export const SETUP_FAILED_PATH = "/login?error=setup";
/** A turned-away sign-in only removes the auth account it has just made. */
export const FRESH_ACCOUNT_MS = 15 * 60_000;
/** Abuse guard for the public form: past this many new form rows in an hour, nothing more is stored. */
export const MAX_FORM_ROWS_PER_HOUR = 100;
export const ALREADY_JOINED = "They already have an account.";
export const REQUESTS_PAGE_SIZE = 25;
export const MAX_REQUEST_EMAILS = 5000;

export interface AccessRequestRow {
  id: string;
  email: string;
  name: string | null;
  instagram: string | null;
  reason: string | null;
  source: RequestSource;
  status: RequestStatus;
  requestCount: number;
  createdAt: Date;
  lastRequestedAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
  joinedAt: Date | null;
}

/** The slice of Supabase's admin API the gate needs (injected so tests need no Supabase). */
export interface GateAdmin extends Pick<UserAdmin, "countActiveSupport"> {
  /** The account as stored right now (not the session token's copy). */
  getUser(userId: string): Promise<{ app_metadata: Record<string, unknown>; created_at: string }>;
  deleteUser(userId: string): Promise<void>;
}

export type GateResult =
  /** Carry on to `provisionUser`. `approved`: an approved request let them in; mark it joined afterwards. */
  | { allow: true; approved: boolean }
  /** No account for them: they have been signed out; send them to `to`. */
  | { allow: false; to: typeof REQUESTED_PATH | typeof SETUP_FAILED_PATH };

export interface RequestInput {
  email: string;
  name?: string | null;
  /** Already normalized (see `normalizeInstagram`). */
  instagram?: string | null;
  reason?: string | null;
  source: RequestSource;
}

/** A handle as stored: no "@" or profile URL, lowercase. null when blank, false when it is not a handle. */
export function normalizeInstagram(raw: string | null | undefined): string | null | false {
  let value = (raw ?? "").trim();
  const url = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#]*)/i.exec(value);
  if (url) value = url[1];
  else if (!value) return null;
  value = value.replace(/^@/, "").toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(value) ? value : false;
}

/**
 * Saves a request. An email already listed keeps its status and source; its count and time move on. From the
 * form, anything filled in replaces what was there; a Google sign-in only fills in a missing name. A blank
 * never wipes a value. `inserted` is true only when this listed the address for the first time.
 */
export async function upsertRequest(input: RequestInput, now: Date = new Date()): Promise<{ inserted: boolean }> {
  const email = normalizeEmail(input.email);
  if (!email) return { inserted: false };
  const name = input.name?.trim().slice(0, 200) || null;
  const instagram = input.instagram || null;
  const reason = input.reason?.trim() || null;
  const newer = (column: AnyPgColumn) => sql`coalesce(excluded.${sql.identifier(column.name)}, ${column})`;
  const [row] = await db
    .insert(accessRequests)
    .values({ email, name, instagram, reason, source: input.source, createdAt: now, lastRequestedAt: now })
    .onConflictDoUpdate({
      target: accessRequests.email,
      set: {
        requestCount: sql`${accessRequests.requestCount} + 1`,
        lastRequestedAt: now,
        name: input.source === "form" ? newer(accessRequests.name) : sql`coalesce(${accessRequests.name}, excluded.name)`,
        instagram: newer(accessRequests.instagram),
        reason: newer(accessRequests.reason),
      },
    })
    .returning({ requestCount: accessRequests.requestCount });
  // A new row starts at 1; the conflict path has always counted past it.
  return { inserted: row.requestCount === 1 };
}

/** Records a request and, the first time only, emails that they are on the list. A mail failure is logged, never thrown. */
async function listAndNotify(input: RequestInput, now: Date): Promise<void> {
  const { inserted } = await upsertRequest(input, now);
  if (!inserted) return;
  try {
    const result = await sendRequestReceivedEmail({ email: normalizeEmail(input.email), name: input.name });
    if (!result.sent) console.warn(`[access-requests] "on the list" email not sent: ${result.reason}`);
  } catch (err) {
    console.error("could not send the \"on the list\" email:", err);
  }
}

async function isApproved(email: string): Promise<boolean> {
  const [row] = await db
    .select({ id: accessRequests.id })
    .from(accessRequests)
    .where(and(eq(accessRequests.email, email), eq(accessRequests.status, "approved")))
    .limit(1);
  return Boolean(row);
}

/** Marks the approved request for this email as joined (nothing when there is none). */
export async function markJoined(rawEmail: string | null | undefined, now: Date = new Date()): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) return;
  await db
    .update(accessRequests)
    .set({ status: "joined", joinedAt: now })
    .where(and(eq(accessRequests.email, email), eq(accessRequests.status, "approved")));
}

/** Records the request, ends the session and removes the account this sign-in just made. Never lets them in. */
async function turnAway(user: SignedInUser, admin: GateAdmin, signOut: () => Promise<void>, now: Date): Promise<GateResult> {
  let to: typeof REQUESTED_PATH | typeof SETUP_FAILED_PATH = REQUESTED_PATH;
  const fullName = user.user_metadata?.full_name;
  try {
    await listAndNotify({ email: user.email ?? "", name: typeof fullName === "string" ? fullName : null, source: "google" }, now);
  } catch (err) {
    console.error("could not save the access request:", err);
    to = SETUP_FAILED_PATH; // Do not tell them they are on the list when they are not.
  }
  try {
    await signOut();
  } catch (err) {
    console.error("could not sign out a person without an account:", err);
  }
  if (to === REQUESTED_PATH) {
    try {
      const fresh = await admin.getUser(user.id);
      const age = now.getTime() - new Date(fresh.created_at).getTime();
      if (age < FRESH_ACCOUNT_MS && fresh.app_metadata[STATUS_KEY] == null) await admin.deleteUser(user.id);
    } catch (err) {
      console.error("could not remove the unused sign-in account:", err);
    }
  }
  return { allow: false, to };
}

/** Run before `provisionUser` on every sign-in. Throws only while deciding, before anything has been changed. */
export async function gateNewcomer(user: SignedInUser, admin: GateAdmin, signOut: () => Promise<void>, now: Date = new Date()): Promise<GateResult> {
  const pass: GateResult = { allow: true, approved: false };
  // A status is never taken away once stored, so one in the session's copy settles it without asking again.
  if (user.app_metadata?.[STATUS_KEY] != null) return pass;
  const fresh = await admin.getUser(user.id);
  if (fresh.app_metadata[STATUS_KEY] != null) return pass;
  if (await hasMembership(user.id)) return pass;
  if ((await admin.countActiveSupport()) === 0) return pass;

  const email = normalizeEmail(user.email);
  if (email && isEmailVerified(user)) {
    if (await isApproved(email)) return { allow: true, approved: true };
    if (await hasOpenInvite(email)) return pass;
  }
  return turnAway(user, admin, signOut, now);
}

/**
 * The public "Request access" form. Says nothing about what it did: an email that already has an account
 * is simply not stored.
 */
export async function submitFormRequest(input: Omit<RequestInput, "source">, deps: { findUserIdByEmail(email: string): Promise<string | null> }, now: Date = new Date()): Promise<void> {
  const email = normalizeEmail(input.email);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(accessRequests)
    .where(and(eq(accessRequests.source, "form"), gte(accessRequests.createdAt, new Date(now.getTime() - 3_600_000))));
  if (n > MAX_FORM_ROWS_PER_HOUR) return;
  if (await deps.findUserIdByEmail(email)) return;
  await listAndNotify({ ...input, email, source: "form" }, now);
}

/** How many requests have each status (one grouped query). */
export async function countRequests(): Promise<RequestCounts> {
  const rows = await db
    .select({ status: accessRequests.status, n: sql<number>`count(*)::int` })
    .from(accessRequests)
    .groupBy(accessRequests.status);
  const counts: RequestCounts = { new: 0, approved: 0, joined: 0, declined: 0 };
  for (const r of rows) counts[r.status] = r.n;
  return counts;
}

/** Newest first; the id settles requests made at the same moment, so pages never overlap. */
const NEWEST_FIRST = [desc(accessRequests.createdAt), desc(accessRequests.id)];

/** One page (from 1) of the requests with this status. A page past the end is empty. */
export async function listRequestsPage(status: RequestStatus, page: number, pageSize: number = REQUESTS_PAGE_SIZE): Promise<AccessRequestRow[]> {
  return db
    .select()
    .from(accessRequests)
    .where(eq(accessRequests.status, status))
    .orderBy(...NEWEST_FIRST)
    .limit(pageSize)
    .offset((page - 1) * pageSize);
}

/** The emails of every request with this status, newest first, up to `limit`. */
export async function listRequestEmails(status: RequestStatus, limit: number = MAX_REQUEST_EMAILS): Promise<string[]> {
  const rows = await db
    .select({ email: accessRequests.email })
    .from(accessRequests)
    .where(eq(accessRequests.status, status))
    .orderBy(...NEWEST_FIRST)
    .limit(limit);
  return rows.map((r) => r.email);
}

/**
 * Approve, decline or reopen a request. A joined one cannot be changed (409). `newlyApproved` is the address
 * when this call is what moved it to approved, so the caller knows to email it; otherwise null.
 */
export async function decideRequest(id: string, action: RequestDecision, decidedBy: string, now: Date = new Date()): Promise<{ newlyApproved: string | null }> {
  const status: RequestStatus = action === "approve" ? "approved" : action === "decline" ? "declined" : "new";
  const decided = action === "reopen" ? { decidedAt: null, decidedBy: null } : { decidedAt: now, decidedBy };
  if (action === "approve") {
    // One statement, so two approvals at once cannot both count as the change.
    const [changed] = await db
      .update(accessRequests)
      .set({ status, ...decided })
      .where(and(eq(accessRequests.id, id), ne(accessRequests.status, "joined"), ne(accessRequests.status, "approved")))
      .returning({ email: accessRequests.email });
    if (changed) return { newlyApproved: changed.email };
  }
  const rows = await db
    .update(accessRequests)
    .set({ status, ...decided })
    .where(and(eq(accessRequests.id, id), ne(accessRequests.status, "joined")))
    .returning({ id: accessRequests.id });
  if (rows.length > 0) return { newlyApproved: null };
  const [existing] = await db.select({ id: accessRequests.id }).from(accessRequests).where(eq(accessRequests.id, id)).limit(1);
  if (!existing) throw new AccessError(404, "Not found.");
  throw new MemberError(409, ALREADY_JOINED);
}
