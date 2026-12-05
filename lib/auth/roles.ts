/** The four roles a person can hold in an organization, lowest to highest rank. */
export const ORGANIZATION_ROLES = ["organization_admin", "brand_admin", "editor", "viewer"] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

const RANK: Record<OrganizationRole, number> = { viewer: 0, editor: 1, brand_admin: 2, organization_admin: 3 };

export const ROLE_LABEL: Record<OrganizationRole, string> = {
  organization_admin: "Organization admin",
  brand_admin: "Brand admin",
  editor: "Editor",
  viewer: "Viewer",
};

/** One line on what each role can do, shown beside the role picker and in the invitation email. */
export const ROLE_DESCRIPTION: Record<OrganizationRole, string> = {
  organization_admin: "Everything, across every brand: people, brands and AI keys.",
  brand_admin: "Settings, social accounts, approving and posting for their brands.",
  editor: "Uploads, makes and revises content for their brands.",
  viewer: "Views and downloads only.",
};

/** Rows written before the rename still say owner / staff. */
export function normalizeRole(stored: string): OrganizationRole {
  if (stored === "owner") return "organization_admin";
  if (stored === "staff") return "editor";
  return (ORGANIZATION_ROLES as readonly string[]).includes(stored) ? (stored as OrganizationRole) : "viewer";
}

/** What the chat answers when an editor (or viewer) says "yes" or picks a time: approving and scheduling are a brand admin's. */
export const CANNOT_APPROVE = "Only a brand admin can approve or schedule a video. Ask one to approve it.";

/** The words a person reads when a Viewer tries to change something. */
export const VIEWER_READ_ONLY = "Viewers can look and download, not change things.";

/** What the Claude connector answers when an editor asks for a tool that approves, schedules, posts or changes brand settings. */
export const BRAND_ADMIN_CONNECTOR_ONLY = "Only a brand admin can approve, schedule or post, or change brand settings.";

/** The same for a connector tool that only an organization admin may use. */
export const ORGANIZATION_ADMIN_CONNECTOR_ONLY = "Only an organization admin can do this.";

export const atLeast = (role: OrganizationRole, min: OrganizationRole): boolean => RANK[role] >= RANK[min];
