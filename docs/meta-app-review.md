# Meta App Review: what to submit

State on 2026-12-24: the Nekter app (ID 2288331228567277) is Live, a Tech Provider, and sits under the
verified business portfolio Wonderfly Events LLC. App Review has not been submitted. Until it passes,
only people with a role on the Meta app can connect Instagram or Facebook.

Meta reviews the whole app in every submission and a submission cannot be edited or cancelled once it
is in review. Reviewers do not read code. They sign in with the login we give them, watch one screen
recording per permission, and check the icon, privacy policy, terms and data deletion page.

## Ask only for what the recording can show

The Meta app lists 20 permissions. Nekter's Connect button asks for the five below, plus up to five
more behind switches in `lib/connections/meta-scopes.ts`, for chosen organizations only. On the App Review page, press "remove" on
everything that is not in the first table; that removes it from this request only, not from the app.

### First submission

| Permission | What Nekter does with it | What the recording shows |
|---|---|---|
| `pages_show_list` | Lists the Facebook Pages the person manages so Nekter can find the Page their Instagram account is linked to. | Settings > Social accounts > Connect, the Facebook dialog, then the connected account's name in Nekter. |
| `pages_read_engagement` | Reads the Page's name, follower count and linked Instagram account. | The same connection, then Analytics > Organic for the brand. |
| `instagram_basic` | Reads the Instagram account's name, picture and its posts so past posts appear in Assets and the Calendar. | The connected account in Settings, then its posts in Assets. |
| `instagram_content_publish` | Publishes the reels, carousels and stories the person approved and scheduled in Nekter. | Approve a cut, schedule it, and show the post live on Instagram. |
| `instagram_manage_insights` | Reads reach, views, likes, saves and shares for the account and each post, shown in Analytics. | Analytics > Organic and one post's results. |

That is five: `pages_show_list`, `pages_read_engagement`, `instagram_basic`, `instagram_content_publish` and
`instagram_manage_insights`. `pages_manage_posts` and `read_insights` were dropped because Nekter does not publish to
Facebook Pages or read Page insights, so there is nothing to record for them.

### Leave out of the first submission

| Permission | Why it waits |
|---|---|
| `ads_read`, `business_management` | Only the Paid section uses them, and `business_management` is the one Meta refuses most often. Switch: `NEXT_PUBLIC_META_ADS_SCOPE`. |
| `instagram_manage_comments` | Also used by the Claude connector to read comments and tagged posts. It has a screen: Settings > Comment replies (reading comments and posting the brand's replies). Switch: `NEXT_PUBLIC_META_COMMENTS_SCOPE`. |
| `instagram_manage_messages`, `pages_manage_metadata` | Used by the Claude connector to read direct messages; same problem. Switch: `NEXT_PUBLIC_META_MESSAGES_SCOPE`. |
| `instagram_business_*`, `instagram_manage_contents`, `pages_read_user_content`, `pages_manage_engagement`, Page Mentions | Nekter's code never asks for these. |

## Open questions before pressing Submit

1. Answered. The three switches now apply only to the organizations listed in
   `META_EXTRA_SCOPE_WORKSPACE_IDS` (comma-separated organization ids, server only). Every other
   organization is asked for the five permissions in the first table, and an empty or unset list means
   every organization is. Before this is deployed, set the variable in production to the owner's
   organization id so it keeps all ten. A listed brand keeps them on reconnect; a brand of an
   unlisted organization that reconnects is recorded with the five.
2. Without `business_management`, Pages owned through a Meta business portfolio may not be listed and
   the connection would fail with "No Facebook Pages found on this account". Test a connection with the
   ads switch off before relying on it.
3. There is no Disconnect button in Nekter. The data deletion page tells people to remove Nekter in
   Facebook and to email support, and that is true today, but the deletion itself is done by hand.

## What only the account owner can do

- Upload the app icon (`public/brand/nekter-icon-1024.png`) on the Meta app's Basic settings page.
- Answer the data handling questions.
- Record the screen videos (one per permission in the first table).
- Create a login for the reviewer: an email and password account (Supabase, Authentication, Add user), which signs in at app.nekter.io/login/review, then run scripts/reviewer-account.ts to put it in an organization
  with one brand and a test Instagram account connected.
