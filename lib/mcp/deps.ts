/** The real access checks behind connector tool calls: the same `require*` functions every API route uses. */
import { requireBrand, requireBrandBySlug, requireUser, requireWorkspace } from "@/lib/auth/workspace";
import { getMcpAccess } from "./access-store";
import type { McpDeps } from "./run-tool";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const realDeps: McpDeps = {
  requireUser,
  async requireWorkspace() {
    const { workspaceId, role } = await requireWorkspace();
    return { workspaceId, role };
  },
  async requireBrand(ref) {
    const access = await (UUID.test(ref) ? requireBrand(ref) : requireBrandBySlug(ref));
    return { id: access.brandId, slug: access.slug, name: access.name, workspaceId: access.workspaceId, role: access.role };
  },
  getMcpAccess,
};
