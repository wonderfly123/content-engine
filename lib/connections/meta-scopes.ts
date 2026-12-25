/**
 * The Meta permissions the Connect button asks for, shared by the button and the OAuth callback so
 * the two cannot drift.
 *
 * Everyone is asked for META_BASE_SCOPES. It holds nothing for publishing to a Facebook Page or for Page
 * insights: Nekter does neither, and Meta App Review rejects a permission it cannot see used.
 * Some extra permissions are each behind their own switch, all off unless set to 1:
 *   NEXT_PUBLIC_META_COMMENTS_SCOPE  instagram_manage_comments: reading the comments on a brand's
 *                                    posts and the posts it is tagged in (list_comments, list_tagged_posts).
 *   NEXT_PUBLIC_META_MESSAGES_SCOPE  instagram_manage_messages and pages_manage_metadata: reading the
 *                                    brand's direct messages (list_direct_messages).
 *   NEXT_PUBLIC_META_ADS_SCOPE       ads_read and business_management: reading the brand's ad accounts
 *                                    and ad results for the Paid section.
 * A switch that is on applies only to the organizations listed in META_EXTRA_SCOPE_WORKSPACE_IDS
 * (server only); with that list empty, no organization is asked for an extra permission. This keeps
 * other organizations to what Meta App Review has approved.
 * Meta rejects the whole sign-in when an app asks for a permission it has not been set up for, so
 * turn a switch on only after its permissions have been added to the Meta app. Brands connected
 * before a switch was turned on, or before their organization was listed, must reconnect to grant it.
 */
export const META_BASE_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_insights",
] as const;

export const META_COMMENTS_SCOPE = "instagram_manage_comments";

export const META_MESSAGES_SCOPE = "instagram_manage_messages";
const META_MESSAGES_SCOPES = [META_MESSAGES_SCOPE, "pages_manage_metadata"];

export const META_ADS_SCOPE = "ads_read";
const META_ADS_SCOPES = [META_ADS_SCOPE, "business_management"];

/** The three global switches; a group is asked for only when its switch is "1". */
export interface MetaScopeSwitches {
  comments?: string;
  messages?: string;
  ads?: string;
}

const envSwitches = (): MetaScopeSwitches => ({
  comments: process.env.NEXT_PUBLIC_META_COMMENTS_SCOPE,
  messages: process.env.NEXT_PUBLIC_META_MESSAGES_SCOPE,
  ads: process.env.NEXT_PUBLIC_META_ADS_SCOPE,
});

/**
 * The permissions to ask for. `listed` says whether the organization is one that may be asked for the
 * optional groups (lib/connections/meta-scopes-workspace.ts); any other gets the base five only.
 */
export function metaScopes(listed: boolean, switches: MetaScopeSwitches = envSwitches()): string[] {
  const on = (value: string | undefined) => listed && value === "1";
  return [
    ...META_BASE_SCOPES,
    ...(on(switches.comments) ? [META_COMMENTS_SCOPE] : []),
    ...(on(switches.messages) ? META_MESSAGES_SCOPES : []),
    ...(on(switches.ads) ? META_ADS_SCOPES : []),
  ];
}
