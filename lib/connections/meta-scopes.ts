/**
 * The Meta permissions the Connect button asks for, shared by the button and the OAuth callback so
 * the two cannot drift.
 *
 * Some extra permissions are each behind their own switch, both off unless set to 1:
 *   NEXT_PUBLIC_META_COMMENTS_SCOPE  instagram_manage_comments: reading the comments on a brand's
 *                                    posts and the posts it is tagged in (list_comments, list_tagged_posts).
 *   NEXT_PUBLIC_META_MESSAGES_SCOPE  instagram_manage_messages and pages_manage_metadata: reading the
 *                                    brand's direct messages (list_direct_messages).
 *   NEXT_PUBLIC_META_ADS_SCOPE       ads_read and business_management: reading the brand's ad accounts
 *                                    and ad results for the Paid section.
 * Meta rejects the whole sign-in when an app asks for a permission it has not been set up for, so
 * turn a switch on only after its permissions have been added to the Meta app. Brands connected
 * before a switch was turned on must reconnect to grant it.
 */
export const META_BASE_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_insights",
  "pages_manage_posts",
  "read_insights",
] as const;

export const META_COMMENTS_SCOPE = "instagram_manage_comments";

export const META_MESSAGES_SCOPE = "instagram_manage_messages";
const META_MESSAGES_SCOPES = [META_MESSAGES_SCOPE, "pages_manage_metadata"];

export const META_ADS_SCOPE = "ads_read";
const META_ADS_SCOPES = [META_ADS_SCOPE, "business_management"];

export function metaScopes(
  commentsSwitch: string | undefined = process.env.NEXT_PUBLIC_META_COMMENTS_SCOPE,
  messagesSwitch: string | undefined = process.env.NEXT_PUBLIC_META_MESSAGES_SCOPE,
  adsSwitch: string | undefined = process.env.NEXT_PUBLIC_META_ADS_SCOPE,
): string[] {
  return [
    ...META_BASE_SCOPES,
    ...(commentsSwitch === "1" ? [META_COMMENTS_SCOPE] : []),
    ...(messagesSwitch === "1" ? META_MESSAGES_SCOPES : []),
    ...(adsSwitch === "1" ? META_ADS_SCOPES : []),
  ];
}
