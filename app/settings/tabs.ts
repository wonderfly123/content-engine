/** Settings tabs in two groups: the active brand's, and the organization's (every brand in it). */
export const BRAND_TABS = ["persona", "icps", "editor-style", "comment-replies", "music", "storage", "chats", "social-accounts"] as const;
export const ORGANIZATION_TABS = ["team", "ai-keys"] as const;

export type SettingsTab = (typeof BRAND_TABS)[number] | (typeof ORGANIZATION_TABS)[number];

export interface SettingsTabContext {
  hasBrand: boolean;
  /** Brand admin or above in the active brand's organization (Music and Storage). */
  brandAdmin: boolean;
  /** Organization admin in the caller's own organization: the whole Organization group (Team and AI keys) is theirs. */
  organizationAdmin: boolean;
  /** The Chats tab has something to show: Chats is on for the active brand. */
  chats?: boolean;
}

/**
 * Whether the page was rendered for a brand other than the switcher's. The switcher's choice lives in the
 * browser (null until it is known), so the server can pick a different brand, or still show the previous one.
 */
export function showsAnotherBrand(activeBrandId: string | null | undefined, renderedBrandId: string | null): boolean {
  return Boolean(activeBrandId) && activeBrandId !== renderedBrandId;
}

/** Old links to tabs that were folded into the former Integrations tab. */
const OLD_INTEGRATIONS = ["integrations", "app", "connections", "channels"];

function available(tab: string, ctx: SettingsTabContext): tab is SettingsTab {
  if ((ORGANIZATION_TABS as readonly string[]).includes(tab)) return ctx.organizationAdmin;
  if (!(BRAND_TABS as readonly string[]).includes(tab)) return false;
  if (!ctx.hasBrand) return false;
  if (tab === "music" || tab === "storage") return ctx.brandAdmin;
  if (tab === "chats") return ctx.chats === true;
  return true;
}

/**
 * The tab to open for `?tab=`. The old Integrations links open Social accounts when a brand is active, otherwise
 * AI keys. A tab that does not exist or that the caller cannot see opens the first one they can.
 */
export function resolveSettingsTab(requested: string | undefined, ctx: SettingsTabContext): SettingsTab {
  let tab = requested;
  if (tab && OLD_INTEGRATIONS.includes(tab)) tab = ctx.hasBrand ? "social-accounts" : "ai-keys";
  else if (tab === "people") tab = "team";
  if (tab && available(tab, ctx)) return tab;
  if (ctx.hasBrand) return "persona";
  return ctx.organizationAdmin ? "ai-keys" : "persona";
}
