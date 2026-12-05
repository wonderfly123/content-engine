"use server";

/**
 * The caller's own mobile number, for texting the editor: add it, confirm it with the code sent
 * by text, or remove it. Acts only on the signed-in caller's own number.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { brandChatsEnabled } from "@/lib/auth/chats";
import { tryBrandWrite, tryWorkspace, tryWorkspaceWrite } from "@/lib/auth/workspace";
import { CHATS_OFF_MESSAGE } from "@/lib/brands/chats";
import { confirmCode, removePhone as removeMemberPhone, startVerification, turnOffForBrand, turnOnForBrand, type PhoneResult } from "@/lib/conversations/phones";
import { isTextingConfigured } from "@/lib/conversations/texting";

// Carriers require a clear, separate yes before any text is sent; the box is never pre-ticked.
const phoneSchema = z.object({
  phone: z.string().trim().min(7, "Enter a mobile number.").max(32),
  consent: z.literal(true, { errorMap: () => ({ message: "Tick the box to agree to receive texts." }) }),
});
const codeSchema = z.object({ code: z.string().trim().min(6, "Enter the 6-digit code.").max(12) });

export async function startPhoneVerification(input: { phone: string; consent: boolean }): Promise<PhoneResult> {
  const parsed = phoneSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Enter a mobile number." };
  // Texting the editor makes content, so adding a number is an editor's (a viewer is refused).
  const access = await tryWorkspaceWrite();
  if (!access) return { ok: false, error: "Sign in to manage your number." };
  if (!isTextingConfigured()) return { ok: false, error: "Texting isn't switched on yet." };
  const result = await startVerification(access.user.userId, parsed.data.phone);
  revalidatePath("/settings");
  return result;
}

/** Confirms the code and turns texting on for the brand whose Settings it was added from. */
export async function confirmPhone(input: { code: string; brandId: string }): Promise<PhoneResult> {
  const parsed = codeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Enter the 6-digit code." };
  const brand = await tryBrandWrite(input.brandId);
  if (!brand) return { ok: false, error: "Pick one of your brands first." };
  // Texting the editor is part of Chats: it cannot be turned on for a brand that has Chats off.
  if (!(await brandChatsEnabled(brand.brandId))) return { ok: false, error: CHATS_OFF_MESSAGE };
  const result = await confirmCode(brand.user.userId, parsed.data.code, new Date(), {}, brand.brandId);
  revalidatePath("/settings");
  return result;
}

/** Turns texting on or off for one of the caller's brands. */
export async function setBrandTexting(input: { brandId: string; on: boolean }): Promise<PhoneResult> {
  const brand = await tryBrandWrite(input.brandId);
  if (!brand) return { ok: false, error: "Pick one of your brands first." };
  if (input.on && !(await brandChatsEnabled(brand.brandId))) return { ok: false, error: CHATS_OFF_MESSAGE };
  const result = input.on ? await turnOnForBrand(brand.user.userId, brand.brandId) : await turnOffForBrand(brand.user.userId, brand.brandId);
  revalidatePath("/settings");
  return result;
}

export async function removePhone(): Promise<PhoneResult> {
  // Every role may take its own number off (see the allow-list in lib/auth/__tests__/route-coverage.test.ts).
  const access = await tryWorkspace();
  if (!access) return { ok: false, error: "Sign in to manage your number." };
  const result = await removeMemberPhone(access.user.userId);
  revalidatePath("/settings");
  return result;
}
