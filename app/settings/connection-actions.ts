"use server";

/**
 * Connect, replace or remove one of the workspace's own keys (today: Anthropic).
 * A key is tested against its service before it is stored, and is never sent back to the browser.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { tryOrganizationAdmin } from "@/lib/auth/workspace";
import { removeCredential, saveCredential } from "@/lib/credentials/store";
import { verifyCredential } from "@/lib/credentials/verify";
import { credentialProviderValues } from "@/lib/db/enums";

export type ConnectionResult = { ok: true } | { ok: false; error: string };

const saveSchema = z.object({
  provider: z.enum(credentialProviderValues),
  secret: z.string().trim().min(8, "That key looks too short.").max(500),
});
const removeSchema = z.object({ provider: z.enum(credentialProviderValues) });

function refresh(): void {
  revalidatePath("/settings");
  revalidatePath("/onboarding");
  revalidatePath("/", "layout");
}

export async function saveConnection(input: { provider: string; secret: string }): Promise<ConnectionResult> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid key." };
  // AI keys are an organization admin's.
  const admin = await tryOrganizationAdmin();
  if (!admin) return { ok: false, error: "Only an organization admin can change AI keys." };

  const check = await verifyCredential(parsed.data.provider, parsed.data.secret);
  if (!check.ok) return { ok: false, error: check.error };

  await saveCredential(admin.workspaceId, parsed.data.provider, parsed.data.secret);
  refresh();
  return { ok: true };
}

export async function removeConnection(input: { provider: string }): Promise<ConnectionResult> {
  const parsed = removeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Unknown service." };
  const admin = await tryOrganizationAdmin();
  if (!admin) return { ok: false, error: "Only an organization admin can change AI keys." };

  await removeCredential(admin.workspaceId, parsed.data.provider);
  refresh();
  return { ok: true };
}
