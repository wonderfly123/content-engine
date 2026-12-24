/**
 * The last step of every sign-in (Google return, email sign-in, first visit after confirming an
 * email): set the person up if needed, re-issue the session, and say where to send them. Someone new who
 * has not been invited or approved gets no account: they become an access request (./access-requests).
 */
import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/server";
import { STATUS_KEY, storedRole } from "./access";
import { gateNewcomer, markJoined, type GateAdmin } from "./access-requests";
import { provisionUser, type UserAdmin } from "./provision";
import { safeNext } from "./return-path";

function supabaseUserAdmin(): UserAdmin & GateAdmin {
  const admin = createAdminClient();
  /** The email of every active Nekter Support account (their count decides who is the first account). */
  async function activeSupport(): Promise<string[]> {
    const out: string[] = [];
    for (let page = 1; page <= 50; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
      if (error) throw error;
      for (const u of data.users) if (storedRole(u.app_metadata) === "support" && u.app_metadata?.[STATUS_KEY] === "active") out.push(u.email ?? "");
      if (data.users.length < 200) break;
    }
    return out;
  }
  return {
    async countActiveSupport() {
      return (await activeSupport()).length;
    },
    async getUser(userId) {
      const { data, error } = await admin.auth.admin.getUserById(userId);
      if (error || !data.user) throw error ?? new Error("user not found");
      return { app_metadata: { ...(data.user.app_metadata ?? {}) }, created_at: data.user.created_at };
    },
    async deleteUser(userId) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw error;
    },
    async getAppMetadata(userId) {
      const { data, error } = await admin.auth.admin.getUserById(userId);
      if (error || !data.user) throw error ?? new Error("user not found");
      return { ...(data.user.app_metadata ?? {}) };
    },
    async setAppMetadata(userId, appMetadata) {
      const { error } = await admin.auth.admin.updateUserById(userId, { app_metadata: appMetadata });
      if (error) throw error;
    },
  };
}

/**
 * Returns the path to send the user to (it may carry a query string), or null when set-up failed.
 * A brand-new account with a workspace of its own starts at onboarding; someone who joined a
 * workspace by invitation, and everyone else, goes where they were headed. Someone turned away (no
 * account for them yet) is signed out and sent back to /login.
 */
export async function finishSignIn(supabase: SupabaseClient, user: User, next: string | null): Promise<string | null> {
  try {
    const admin = supabaseUserAdmin();
    const gate = await gateNewcomer(user, admin, async () => {
      // A failed global sign-out can leave the cookies in place; clearing this browser's session is what matters.
      const { error } = await supabase.auth.signOut();
      if (error) await supabase.auth.signOut({ scope: "local" });
    });
    if (!gate.allow) return gate.to;
    const result = await provisionUser(user, admin);
    // Bookkeeping only: they have their account whether or not the request list could be updated.
    if (gate.approved) await markJoined(user.email).catch((err) => console.error("could not mark the access request joined:", err));
    // Re-issue the session so the new role and status are inside the token straight away. Done on every
    // sign-in, not only when something changed: a token that is older than the stored status would
    // otherwise send the person round /auth/welcome again.
    await supabase.auth.refreshSession();
    // A brand-new account has no brand yet: start with adding one.
    return result.isNew ? "/onboarding" : safeNext(next);
  } catch (err) {
    console.error("sign-in set-up failed:", err);
    return null;
  }
}
