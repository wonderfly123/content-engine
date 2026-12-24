/**
 * The Meta permissions the Connect button asks for, shared by the button and the OAuth callback so
 * the two cannot drift.
 *
 * `instagram_manage_comments` (reading the comments on a brand's posts and the posts it is tagged in,
 * for the connector's list_comments and list_tagged_posts tools) is only asked for when
 * NEXT_PUBLIC_META_COMMENTS_SCOPE=1. Meta rejects the whole sign-in when an app asks for a
 * permission it has not been set up for, so turn the switch on only after the permission has been
 * added to the Meta app. Brands connected before the switch must reconnect to grant it.
 */
export const META_BASE_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_insights",
  "pages_manage_posts",
  "read_insights",
  "ads_read",
  "business_management",
] as const;

export const META_COMMENTS_SCOPE = "instagram_manage_comments";

export function metaScopes(commentsSwitch: string | undefined = process.env.NEXT_PUBLIC_META_COMMENTS_SCOPE): string[] {
  return commentsSwitch === "1" ? [...META_BASE_SCOPES, META_COMMENTS_SCOPE] : [...META_BASE_SCOPES];
}
