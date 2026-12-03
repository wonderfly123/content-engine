import { skillArchive } from "@/lib/mcp/skill-bundle";
import { withSkillToken } from "@/lib/mcp/skill-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The nekter-editor skill as a .tar.gz, for `curl ... | tar -xz` on a person's own computer. There is
 * no session: the short-lived signed `?token=` that get_editor_setup issues is the key (lib/mcp/skill-token.ts).
 */
export const GET = withSkillToken(async () => {
  const body = await skillArchive();
  return new Response(new Uint8Array(body), {
    headers: { "Content-Type": "application/gzip", "Content-Disposition": 'attachment; filename="nekter-editor.tar.gz"', "Cache-Control": "no-store" },
  });
});
