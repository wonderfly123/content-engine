/**
 * What the web UI shows each role. Pure; `useCan` in lib/stores/brand-store.ts reads the caller's role
 * for the brand on screen. This only hides controls so people do not see dead buttons: the server
 * refuses the same actions either way (lib/auth/workspace.ts).
 *
 *   edit     upload, make, revise, delete and take notes: Editor and above
 *   approve  approve, schedule, unschedule and post: Brand admin and above
 */
import { atLeast, type OrganizationRole } from "./roles";

export type UiAction = "edit" | "approve";

const MIN_ROLE: Record<UiAction, OrganizationRole> = { edit: "editor", approve: "brand_admin" };

/** The line an Editor reads where an approval control would be the natural next step. */
export const APPROVAL_NOTE = "A brand admin approves and schedules.";

/** A role not known yet (the brand list is still loading) counts as allowed, so controls do not flicker away. */
export function can(role: OrganizationRole | null | undefined, action: UiAction): boolean {
  if (!role) return true;
  return atLeast(role, MIN_ROLE[action]);
}
