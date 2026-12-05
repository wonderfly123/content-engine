# Self-serve Nekter: design

Date: 2026-12-04. Status: draft for Jordan's review.

## Goal

A stranger can sign up, set up an organization and a brand, fill their asset library and make content without help from Nekter Support. Roles and names are clear enough that nobody confuses a customer admin with Nekter's own access.

## Names (decided)

| Word | Meaning | Replaces |
|---|---|---|
| Organization | The container that owns brands, people and (later) billing | Workspace |
| Brand | The unit inside an organization | (same) |
| Nekter Support | Platform-wide role, at `/support` | Admin, `/admin` |
| Organization admin | Customer role across every brand | Owner |
| Brand admin | Customer role on chosen brands | (new) |
| Editor | Customer role on chosen brands | Staff |
| Viewer | Customer role on chosen brands | (new) |

Never use "staff", "global", "workspace" or "user" as a role name in the product.

## What each role can do (decided)

| Action | Organization admin | Brand admin | Editor | Viewer |
|---|---|---|---|---|
| View cuts, browse and download assets | yes | yes | yes | yes |
| Upload, make and revise content, briefs, drafts | yes | yes | yes | no |
| Approve and post; connect Instagram; brand settings; put a brand live | yes | yes | no | no |
| Music library, clip retention, permanent delete | yes | yes | no | no |
| Add a brand; invite, remove and change people; AI keys; rename the organization; billing | yes | no | no | no |

Nekter Support has none of these by default. It gets the Support area (part 2).

## Part 1: roles and names

- Change every customer-facing string from workspace/owner/staff/admin to the names above. Database table names (`workspaces`, `workspace_members`) stay as they are; only labels, types and new code use the new words.
- Role values in `workspace_members.role` become `organization_admin`, `brand_admin`, `editor`, `viewer`. Migrate `owner` to `organization_admin` and `staff` to `editor`.
- A person has one role per organization plus a brand list (`brand_ids`, as today). Organization admin always has every brand. Limitation accepted for now: one person cannot be Brand admin on one brand and Viewer on another.
- Guards in `lib/auth/workspace.ts`: add `requireBrandAdmin` (Brand admin or Organization admin on that brand) and a write guard that refuses every write for a Viewer. Move the brand-level checks that use `requireBrandOwner` today (brand settings, Instagram connect, put live, music, retention, purge) to `requireBrandAdmin`. Keep `lib/auth/__tests__/route-coverage.test.ts` passing and extend it so every write route names a minimum role.
- Settings > People: role picker with the four roles; an Organization admin can promote, demote and remove anyone, with a rule that the last Organization admin cannot be removed or demoted.
- Clear up doubled words: Settings "People" becomes "Team"; Support's list becomes "All people"; Assets "People" stays. The API-key card is "AI keys"; Instagram/Facebook is "Social accounts". One name for the Claude setup everywhere: "Claude connector".

Done when: all four roles can be assigned in Settings, each is refused on the server for actions above its line, and no screen says workspace, owner or staff.

## Part 2: Nekter Support area

- Move `/admin` and `/api/admin` to `/support` and `/api/support`, with redirects. Platform role `ce_role` value `admin` becomes `support`.
- Stop the platform role switching product features (local reels, skip onboarding, advanced editor style). Those become their own flags.
- "View as": Support opens any organization read-only. Every use is written to a log with who, which organization and when.
- New page: organizations list with disable/enable, storage limit, AI key source and cap (part 4). The API for the first two exists with no screen.
- Move the shared AI key off Jordan's customer organization into its own platform setting, so Support and that organization are separate things.
- Fix the approve dialog text that says admins see every workspace.
- Spend page, in two views:
  - Per organization, this month: AI spend on Nekter's key (already recorded in `platform_key_usage`), storage used in R2 priced per GB (already known per organization from the `ws/<id>/` prefix), and cloud editor job cost. This is what shows which customers cost money.
  - Per service, this month: Anthropic, Cloudflare R2, Supabase, Vercel, editor compute, Voyage, Resend, music. Pulled from each service's usage or billing API where one exists; flat monthly fees are typed in once. Each figure is labelled "measured" or "entered".

Done when: nothing under `/admin` remains, Support can read any organization without being a member, and the log shows it.

## Part 3: organization self-management

- Rename the organization in Settings. At sign-up the name is filled from the brand name and can be edited in the first onboarding step.
- Leave an organization (not allowed for the last Organization admin).
- Belong to more than one organization, with a switcher. Today every admin action runs against the oldest membership only (`homeWorkspace`).

Done when: a person in two organizations can switch between them and administer either.

## Part 4: first run that works for any brand

Onboarding (new organizations only; invited people skip all of it):

- Step 1 sets brand name and organization name.
- New step "Set up your asset library", skippable.
- If skipped, Assets shows a setup screen instead of the library until they: watch the short video, confirm brand details, and confirm their tags.

Assets per brand, stored as data:

- Tag list. The AI proposes one from the brand research; the customer edits it. Replaces the Windandsea-only file (`lib/assets/tag-vocabulary.ts`, `config/tagging/windandsea.json`).
- Content/event types. Replaces the fixed list in `lib/assets/vocab.ts`.
- Event-facts prompt built from brand details. Replaces the coconut text in `lib/assets/event-facts.ts`.
- Setup screen also shows storage used and limit, how long raw clips are kept, and how to upload from a phone.

AI keys:

- Onboarding (brand research, proposing tags) always runs on Nekter's key.
- Tagging and event names run on Nekter's key up to $10 per organization. At 80% and at 100% the Organization admins get an in-app notice and an email asking them to add their own key. After the cap, uploads still work and clips wait untagged; tagging resumes when a key is added. A paywall to raise the cap comes later (part 6).
- Editor, briefs and drafts need the organization's own key.
- Support can switch any organization between "Nekter's key" and "their own key" and change its cap.

Other fixes:

- iPhone-first sign-up: the app calls the same account set-up the web does, so a first sign-in on the phone works.
- Remove founder defaults from shared code: the default voice file, paths on Jordan's Mac, coconut placeholder text.

Done when: a new non-coconut brand goes from sign-up to tagged clips with no Windandsea wording anywhere and no help.

## Part 5: email, help and terms

- Send all mail through Resend from `nekter.io` (replaces the Gmail SMTP sender). `support@nekter.io` forwards to Jordan.
- Emails: welcome, invite, added/removed/role changed, Instagram disconnected, storage nearly full, AI allowance at 80% and 100%, problem report received. No password reset: sign-in is Google only.
- Help page and the support address on error pages (replaces Jordan's personal address in `app/error.tsx`, `app/(brand)/error.tsx`; fills `supportEmail` in `lib/site.ts`).
- Login page links Terms and Privacy; save the acceptance date and terms version per person.
- Terms and privacy cover: ownership of and rights to footage, people and music; AI output may be wrong and the customer is responsible for what is posted; no promise of reach or results; not affiliated with Meta; outside services that process data; own-key use is billed by Anthropic; retention and deletion; acceptable use; ending an account; limits on liability. A lawyer reads these before launch.
- Data deletion page (Meta requires it).

## Part 6: billing (later)

- Plans and payments, with a paywall to raise the tagging cap and storage. Not designed yet.
- Cloud editor billed by usage, once it is opened to customers.

## Part 7: launch readiness (runs alongside from the start)

- Meta: business verification, tech-provider access verification, app details, advanced access per permission with a recording each, and a reviewer login. First submission drops `ads_read` and `business_management`.
- Confirm the shared browser password gate (`BASIC_AUTH_*`) is off in production.
- Apply the migrations whose headers say "not yet applied to production" and bring the core tables into the migration folder.

## Added on review (2026-12-04)

Part 1, roles:

- Invites carry a role. `workspace_invites` has no role column today, so every invite joins at one level.
- The Claude connector follows the person's role. Today its switches are per organization only (`lib/mcp/access.ts`), so a Viewer with the connector could write.
- Upload links (`/u/[token]`): only Editor and above can create them; decide whether a link outlives the person who made it.
- The iPhone app respects roles (a Viewer sees no upload) and gets a brand and organization switcher.
- A test suite that proves one organization cannot read or change another's data, across every route. All isolation is in app code; the database has no row policies to fall back on.

Part 2, Support:

- Limits against abuse of open sign-up: the free tagging allowance and storage are counted per person as well as per organization, so making ten organizations does not give ten allowances. Cap organizations created per person.
- An alert to Jordan when total monthly spend, or one organization's spend, crosses a set amount.
- What a disabled organization sees, and how they reach Support.

Part 3, organization self-management:

- Delete a brand, delete an organization, delete your own account, and export your footage. None exist for customers today. Apple requires in-app account deletion; Meta requires a deletion route.
- An invite to someone who already has their own organization needs the switcher, so invites to existing customers depend on this part.

Part 4, first run:

- Storage stays as it is: one R2 bucket with a folder per organization (`ws/<organization id>/`), one database split by brand and organization. No bucket or database per customer.
- Media drive (the read-only local mount of the library): proposed, not yet confirmed by Jordan, to leave it off for new organizations at launch, since downloads through the connector need no setup. Before it is offered to customers the app must issue the key itself, limited to that organization's folder and expiring; a hand-made key covering the whole bucket never goes to a customer. Whether R2 can limit a key to one folder is researched and verified when part 4 starts (agreed 2026-12-05). If it can, build the button below and keep the skill's media drive guide as it is. If it cannot, the drive stays an internal tool for Jordan's own organization and is never offered to customers.
  - How customers turn it on (Jordan's idea, 2026-12-05): a button in the asset library, "Open the library as a folder on this Mac". It creates the folder-limited, read-only, expiring key and shows the one setup command; the editor skill already knows how to check and use the drive (`workers/editor/local/media-drive.md`). The drive shows every brand in the organization, so the button is offered only to people who have every brand.
- Storage billing (part 6) needs no change to the layout: the app already records each organization's bytes and enforces `storage_limit_bytes`. A plan sets that limit; a monthly check compares the app's totals with the bucket's real folder sizes.

- In-app notices. No notification system was found, and the allowance warnings, Instagram disconnects and role changes all need one.
- Brand look per brand: font, colours and logo for on-screen text. Render uses one font file today.
- Review-screen renders (opening text, captions, voice-over burned in the cloud) stay on for every organization at launch, with a daily limit per organization (decided 2026-12-04). Support can change an organization's limit. When the limit is reached the Review screen says so and when it resets.
- Generic editor skill (decided 2026-12-04):
  - The shared editor skill has no brand in it: no coconut examples, no Wonderfly or Windandsea wording. Everything brand-specific is read from that brand's profile and Editor style in the app.
  - The skill learns from the customer. After each round of review notes it asks what to keep, and saves it to the brand's Editor style through the connector, so the next cut follows it. It also tells the customer plainly that editing and giving notes is how it gets better.
  - What it learns is saved per brand in the app, not in the skill file on their computer, so it follows the brand across computers and teammates and survives skill updates.
  - Training (the guided first session) has one exercise that covers both: the customer pastes a reel they like, the editor remakes it with their footage, and the pacing, text style and music taste from it are saved to their Editor style. The same session shows how to add more reels and styles later.
- Editing is local only at launch (decided 2026-12-04): new organizations make cuts on their own computer through the Claude connector, and the cloud editor is not offered to them. This needs a guided connector and editor-skill install that works for any brand with no help. The cloud editor opens later, scaled up and billed by usage (part 6), with per-organization limits added then.
- Remove texting from the product entirely (decided 2026-12-04): the onboarding step, the Settings sign-up, the `/texting` page and the Salesmsg code.
- General rate limits on sign-up, invites and uploads. Only a few specific ones exist.

Part 5, email and terms:

- A sign-in option besides Google (email link), for customers without Google and for the Meta reviewer.
- If the iPhone app is on the App Store with Google sign-in, Apple expects Sign in with Apple alongside it. Not in the app today.
- The terms say Support can view an organization's content to help, and that the view is logged.
- Email basics: unsubscribe for non-essential mail, and bounce handling.

## Order

Parts 1 and 2 together, then 3, then 4 and 5 together, then 6. Part 7 from day one. Each part gets its own implementation plan when it starts.

## Open questions

1. Is the $10 tagging allowance one-time per organization, or does it reset each month?
2. When Support switches an organization to Nekter's key, does that cover the editor, briefs and drafts too, or only tagging?
