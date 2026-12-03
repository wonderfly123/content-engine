/**
 * Finds people in Supabase auth for Settings > People: by email (to add someone who has signed in
 * before) and emails by id (to list members). Read-only: it never creates a user or sends email.
 * Uses the secret-key client (lib/supabase/server.ts), loaded only when called.
 */

const PAGE = 200;
const MAX_PAGES = 50;

async function admin() {
  const { createAdminClient } = await import("@/lib/supabase/server");
  return createAdminClient();
}

/** The user id for an email (case-insensitive), or null when nobody with that email has signed in. Throws when Supabase can't be asked. */
export async function findUserIdByEmail(email: string): Promise<string | null> {
  const wanted = email.trim().toLowerCase();
  if (!wanted) return null;
  const client = await admin();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: PAGE });
    if (error) throw error;
    const hit = data.users.find((u) => (u.email ?? "").toLowerCase() === wanted);
    if (hit) return hit.id;
    if (data.users.length < PAGE) break;
  }
  return null;
}

/** Emails for these user ids. Anyone it can't find (or every one, when Supabase can't be asked) is left out. */
export async function emailsFor(userIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (userIds.length === 0) return out;
  try {
    const client = await admin();
    await Promise.all(
      [...new Set(userIds)].map(async (id) => {
        const { data } = await client.auth.admin.getUserById(id);
        if (data?.user?.email) out.set(id, data.user.email);
      }),
    );
  } catch {
    // Emails are for display; the list still shows everyone.
  }
  return out;
}

/** The name on someone's account (their Google name), or null when it has none or Supabase can't be asked. Used in invitation emails. */
export async function displayNameFor(userId: string): Promise<string | null> {
  try {
    const { data } = await (await admin()).auth.admin.getUserById(userId);
    const name = data?.user?.user_metadata?.full_name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}
