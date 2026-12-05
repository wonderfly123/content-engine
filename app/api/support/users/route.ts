import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { FLAG_VALUES, FLAGS_KEY, ROLE_KEY, STATUS_KEY, SUPPORT_ROLE_VALUE, WAITING_SINCE_KEY, hasFlag, storedRole, storedStatus, type Flag, type Role, type Status } from "@/lib/auth/access";
import { approveSchema, approveUser, type ApproveAdmin } from "@/lib/auth/approve";
import { DELETE_SELF, deletePerson, deleteSchema, type DeleteAdmin } from "@/lib/auth/delete-person";
import { MemberError } from "@/lib/auth/members";
import { requireSupport } from "@/lib/auth/session";
import { AccessError, guard } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface SupportUser {
  id: string;
  email: string;
  role: Role;
  status: Status;
  /** The product behaviours switched on for them (a Nekter Support account with none stored shows all three: see hasFlag). */
  flags: Flag[];
  /** The name on their account, when it has one. */
  name: string | null;
  /** How they signed up ("google", "email"), when known. */
  provider: string | null;
  /** When they started waiting for approval (only for people waiting). */
  waitingSince: string | null;
  lastSignInAt: string | null;
  createdAt: string;
  isYou: boolean;
}

async function listAll(youId: string): Promise<SupportUser[]> {
  // Loaded here, after the Support check, so nothing with the service key is touched for other callers.
  const { createAdminClient } = await import("@/lib/supabase/server");
  const admin = createAdminClient();
  const out: SupportUser[] = [];
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    for (const u of data.users) {
      const meta = (u.app_metadata ?? {}) as Record<string, unknown>;
      const role = storedRole(meta);
      const stored = meta[FLAGS_KEY];
      const have = { role, flags: Array.isArray(stored) ? stored.filter((f): f is Flag => (FLAG_VALUES as readonly string[]).includes(f)) : [], flagsExplicit: FLAGS_KEY in meta };
      out.push({
        id: u.id,
        email: u.email ?? "",
        role,
        status: storedStatus(meta) ?? "pending",
        flags: FLAG_VALUES.filter((f) => hasFlag(have, f)),
        name: typeof u.user_metadata?.full_name === "string" && u.user_metadata.full_name.trim() ? u.user_metadata.full_name.trim() : null,
        provider: typeof meta.provider === "string" ? meta.provider : null,
        waitingSince: typeof meta[WAITING_SINCE_KEY] === "string" ? (meta[WAITING_SINCE_KEY] as string) : null,
        lastSignInAt: u.last_sign_in_at ?? null,
        createdAt: u.created_at,
        isYou: u.id === youId,
      });
    }
    if (data.users.length < 200) break;
  }
  // People waiting for approval come first (longest wait first), then the rest.
  const rank: Record<Status, number> = { waiting: 0, pending: 1, active: 2, disabled: 3 };
  return out.sort((a, b) => rank[a.status] - rank[b.status] || (a.waitingSince ?? "").localeCompare(b.waitingSince ?? "") || a.email.localeCompare(b.email));
}

export const GET = guard(async (): Promise<NextResponse> => {
  try {
    const me = await requireSupport();
    return NextResponse.json({ users: await listAll(me.userId) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
});

const simpleSchema = z.object({
  id: z.string().uuid(),
  action: z.enum(["disable", "make_support", "make_user"]),
});
/** Switch product behaviours on or off for a person. Only the known flags are accepted. */
const flagsSchema = z.object({
  id: z.string().uuid(),
  action: z.literal("set_flags"),
  flags: z.array(z.enum(FLAG_VALUES)).max(FLAG_VALUES.length),
});
// "approve" carries the role and where the person goes; declining a request is "disable".
// "delete" removes a person who is already disabled (lib/auth/delete-person.ts).
const patchSchema = z.union([approveSchema, deleteSchema, flagsSchema, simpleSchema]);

function supabaseApproveAdmin(admin: Awaited<ReturnType<typeof getAdmin>>): ApproveAdmin {
  return {
    async getUser(userId) {
      const { data, error } = await admin.auth.admin.getUserById(userId);
      if (error || !data.user) throw new AccessError(404, "user not found");
      return data.user;
    },
    async setAppMetadata(userId, appMetadata) {
      const { error } = await admin.auth.admin.updateUserById(userId, { app_metadata: appMetadata });
      if (error) throw error;
    },
  };
}

function supabaseDeleteAdmin(admin: Awaited<ReturnType<typeof getAdmin>>): DeleteAdmin {
  const gone = (e: { status?: number; code?: string }) => e.status === 404 || e.code === "user_not_found";
  return {
    async getUser(userId) {
      const { data, error } = await admin.auth.admin.getUserById(userId);
      if (error && !gone(error)) throw error;
      return data?.user ?? null;
    },
    async deleteUser(userId) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error && !gone(error)) throw error;
    },
  };
}

async function getAdmin() {
  const { createAdminClient } = await import("@/lib/supabase/server");
  return createAdminClient();
}

export const PATCH = guard(async (req: NextRequest): Promise<NextResponse> => {
  let me;
  try {
    me = await requireSupport();
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { id, action } = parsed.data;
  if (id === me.userId && action === "delete") return NextResponse.json({ error: DELETE_SELF }, { status: 400 });
  // Nobody can lock themselves out or strip their own Nekter Support role.
  if (id === me.userId && (action === "disable" || action === "make_user")) {
    return NextResponse.json({ error: "You can't remove your own access. Ask another Nekter Support person." }, { status: 400 });
  }
  try {
    const admin = await getAdmin();
    if (parsed.data.action === "approve") {
      await approveUser(parsed.data, supabaseApproveAdmin(admin));
      return NextResponse.json({ users: await listAll(me.userId) });
    }
    if (parsed.data.action === "delete") {
      await deletePerson(parsed.data, me.userId, supabaseDeleteAdmin(admin));
      return NextResponse.json({ users: await listAll(me.userId) });
    }
    const { data, error } = await admin.auth.admin.getUserById(id);
    if (error || !data.user) throw new Error("user not found");
    const meta = { ...(data.user.app_metadata ?? {}) } as Record<string, unknown>;
    if (parsed.data.action === "set_flags") meta[FLAGS_KEY] = [...new Set(parsed.data.flags)];
    if (action === "disable") meta[STATUS_KEY] = "disabled";
    if (action === "make_support" || action === "make_user") {
      // Only for people who are already in: someone waiting is approved (with an organization) instead.
      if (storedStatus(meta) !== "active") return NextResponse.json({ error: "Approve them first." }, { status: 400 });
      meta[ROLE_KEY] = action === "make_support" ? SUPPORT_ROLE_VALUE : "user";
    }
    if (!meta[ROLE_KEY]) meta[ROLE_KEY] = "user";
    const { error: updateError } = await admin.auth.admin.updateUserById(id, { app_metadata: meta });
    if (updateError) throw updateError;
    return NextResponse.json({ users: await listAll(me.userId) });
  } catch (err) {
    if (err instanceof AccessError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof MemberError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
