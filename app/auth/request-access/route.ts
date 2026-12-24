import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { normalizeInstagram, submitFormRequest } from "@/lib/auth/access-requests";
import { findUserIdByEmail } from "@/lib/auth/user-lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const formSchema = z.object({
  firstName: z.string({ message: "Enter your first name." }).trim().min(1, "Enter your first name.").max(40, "Keep your first name under 40 characters."),
  lastName: z.string({ message: "Enter your last name." }).trim().min(1, "Enter your last name.").max(40, "Keep your last name under 40 characters."),
  email: z.string({ message: "Enter a valid email address." }).trim().max(254, "Enter a valid email address.").email("Enter a valid email address."),
  instagram: z.string().max(200, "That doesn't look like an Instagram handle.").nullish(),
  reason: z.string().trim().max(500, "Keep that under 500 characters.").nullish(),
});

const invalid = (error: string, field: string) => NextResponse.json({ error, field }, { status: 400 });

/**
 * The sign-in page's "Request access" form. Public (under /auth/). Every valid submission gets the same
 * answer, so it never reveals whether an email has an account.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  // "website" is a field people never see; only a bot fills it in.
  if (body?.website) return NextResponse.json({ ok: true });
  const parsed = formSchema.safeParse(body ?? {});
  if (!parsed.success) return invalid(parsed.error.issues[0].message, String(parsed.error.issues[0].path[0]));
  const instagram = normalizeInstagram(parsed.data.instagram);
  if (instagram === false) return invalid("That doesn't look like an Instagram handle.", "instagram");
  if (instagram === null) return invalid("Enter your Instagram handle.", "instagram");
  try {
    const { firstName, lastName, email, reason } = parsed.data;
    await submitFormRequest({ email, name: `${firstName} ${lastName}`, instagram, reason }, { findUserIdByEmail });
  } catch (err) {
    console.error("request access failed:", err);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
