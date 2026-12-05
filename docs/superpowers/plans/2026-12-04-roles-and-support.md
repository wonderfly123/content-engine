# Roles, names and Nekter Support: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four customer roles (Organization admin, Brand admin, Editor, Viewer) enforced on the server, the word "Organization" everywhere a customer reads, and the platform area moved to `/support` as Nekter Support with read-only "view as", an organizations page and a spend page.

**Architecture:** One new module, `lib/auth/roles.ts`, owns role names, rank and labels. `lib/auth/workspace.ts` keeps being the only place that decides access and gains role-aware guards plus one central rule: a Viewer is refused on every write. Database changes are additive only (new enum values, new columns, new tables), so the code running in production today keeps working until the new code deploys. Database table names stay `workspaces` / `workspace_members`.

**Tech stack:** Next.js app router, Drizzle with hand-written SQL in `drizzle/`, Supabase auth (`app_metadata` claims), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-self-serve-design.md` (parts 1 and 2, plus their "Added on review" items).

## Rules for every task

- Work only in `/Users/jordan/ce-self-serve-roles` (branch `self-serve-roles-support`). Never touch `/Users/jordan/content_engine`.
- Never run `npm run build`, `npm run dev`, `db:push`, `db:migrate` or any command that writes to a database. Migrations are written as SQL files and left unapplied; each new file's header says "Not yet applied to production".
- Verify with `npm run typecheck` and `npx vitest run <paths>`; before finishing a task run the full `npm test` and `npm run lint`.
- Test first: write the failing test, see it fail, then implement.
- Files stay under 500 lines. No secrets in code.
- Never delete a file outright; `git mv` it, or move it to `.trash/` keeping its relative path.
- Commit at the end of each task with a plain-language message ending in the line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Do not push.
- Customer-facing words: Organization, Brand, Organization admin, Brand admin, Editor, Viewer, Nekter Support. Never "workspace", "owner", "staff", "global" or "user" as a role in anything a person reads.

## File map

| File | Responsibility |
|---|---|
| `lib/auth/roles.ts` (new) | Role values, rank, `atLeast`, labels, `normalizeRole` (old values to new) |
| `lib/db/enums.ts` | `workspaceRoleValues` gains the four new values and keeps `owner`, `staff` for old rows |
| `lib/auth/workspace.ts` | Role-aware guards, the Viewer write rule, Support "view as" membership |
| `lib/auth/access.ts` | Platform role `support`, `/support` prefixes, feature flags |
| `drizzle/0029_roles.sql` (new) | Enum values, `workspace_invites.role` |
| `drizzle/0030_role_backfill.sql` (new) | Rows `owner` to `organization_admin`, `staff` to `editor`; run only after deploy |
| `drizzle/0031_support.sql` (new) | `support_views`, `service_costs` |
| `app/support/**`, `app/api/support/**`, `components/support/**` | Moved from `admin` |

---

### Task 1: role model and guards (library only)

**Files:** create `lib/auth/roles.ts`, `lib/auth/__tests__/roles.test.ts`, `drizzle/0029_roles.sql`, `drizzle/0030_role_backfill.sql`; modify `lib/db/enums.ts`, `lib/db/schema.ts` (invite `role` column), `lib/auth/workspace.ts`; test `lib/auth/__tests__/workspace-roles.test.ts`.

- [ ] Write `roles.test.ts`: rank order viewer < editor < brand_admin < organization_admin; `normalizeRole("owner")` is `organization_admin`, `normalizeRole("staff")` is `editor`, new values pass through; `atLeast`; labels.
- [ ] Implement `lib/auth/roles.ts`:

```ts
export const ORGANIZATION_ROLES = ["organization_admin", "brand_admin", "editor", "viewer"] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];
const RANK: Record<OrganizationRole, number> = { viewer: 0, editor: 1, brand_admin: 2, organization_admin: 3 };
export const ROLE_LABEL: Record<OrganizationRole, string> = {
  organization_admin: "Organization admin", brand_admin: "Brand admin", editor: "Editor", viewer: "Viewer",
};
/** Rows written before the rename still say owner / staff. */
export function normalizeRole(stored: string): OrganizationRole {
  if (stored === "owner") return "organization_admin";
  if (stored === "staff") return "editor";
  return (ORGANIZATION_ROLES as readonly string[]).includes(stored) ? (stored as OrganizationRole) : "viewer";
}
export const atLeast = (role: OrganizationRole, min: OrganizationRole): boolean => RANK[role] >= RANK[min];
```

- [ ] `lib/db/enums.ts`: `workspaceRoleValues = ["owner", "staff", "organization_admin", "brand_admin", "editor", "viewer"]`. `schema.ts`: `workspace_invites.role` (`workspace_role`, not null, default `editor`). New members and invites are written with new values only; the default on `workspace_members.role` becomes `organization_admin`.
- [ ] `drizzle/0029_roles.sql`: `ALTER TYPE "workspace_role" ADD VALUE IF NOT EXISTS ...` for the four values; `ALTER TABLE "workspace_invites" ADD COLUMN IF NOT EXISTS "role" "workspace_role" NOT NULL DEFAULT 'editor'`. Note in the header that `ADD VALUE` cannot run inside a transaction with statements that use the new value, which is why the backfill is a separate file. `0030_role_backfill.sql`: two `UPDATE workspace_members` statements and the column default change; header says to run only after the new code is live.
- [ ] `lib/auth/workspace.ts`:
  - `Membership.role` is `OrganizationRole`; every query result passes through `normalizeRole`.
  - Rename `requireOwner` to `requireOrganizationAdmin` and `tryOwner` to `tryOrganizationAdmin`; message constant `ORGANIZATION_ADMIN_ONLY = "Only an organization admin can change this."`.
  - Replace `requireBrandOwner` with `requireBrandAdmin(brandId)`: `atLeast(role, "brand_admin")`, else 403 `"Only a brand admin can change this."`.
  - Viewer write rule: `guard()` records the request method in an `AsyncLocalStorage` when its first argument is a `Request`. `requireWorkspace`, `findBrand` (so `requireBrand`, `requireBrandBySlug`, `requireOwned`) throw 403 `"Viewers can look and download, not change things."` when the role is `viewer` and the method is not GET or HEAD. `guard(handler, { viewerMayPost: true })` opts a read-only POST out.
  - For server actions (no request method): add `tryBrandWrite`, `tryOwnedWrite`, `tryWorkspaceWrite`, which return null for a Viewer.
  - Keep every existing export name that other files import working until Task 2 by leaving thin deprecated aliases (`requireOwner`, `requireBrandOwner`, `tryOwner`, `OWNER_ONLY`).
- [ ] Tests in `workspace-roles.test.ts` (follow the mocking style of the existing tests in `lib/auth/__tests__`): each guard against each of the four roles plus old `owner` / `staff` rows; Viewer GET allowed, POST refused, `viewerMayPost` allowed; Organization admin with a null brand list reaches every brand.
- [ ] `npm run typecheck`, `npm test`, `npm run lint`, commit.

### Task 2: apply the roles to every route and action

**Files:** every file that calls `requireOwner`, `requireBrandOwner`, `tryOwner` (list with `grep -rlE "require(Owner|BrandOwner)\(|tryOwner\(" app lib components`), every `"use server"` file, `lib/auth/__tests__/route-coverage.test.ts`.

- [ ] Extend `route-coverage.test.ts` first, so it fails: no file outside `lib/auth/workspace.ts` may reference the deprecated aliases; every `"use server"` action that writes uses a `*Write` helper or an admin guard.
- [ ] Organization admin only (`requireOrganizationAdmin`): create a brand, start onboarding, people and invites, AI keys, Claude connector switches.
- [ ] Brand admin and above (`requireBrandAdmin`): rename a brand, slug, status, put live; connect Instagram/Facebook (`app/api/oauth/meta/callback/route.ts`); music library; raw-clip retention; permanent delete (`app/api/assets/purge/route.ts`); approving, scheduling and posting content. Find the approve / schedule / publish routes and actions under `app/api/posts`, `app/api/drafts`, `app/api/reels`, `app/api/briefs` and the calendar, and raise them from brand access to `requireBrandAdmin`. List in the commit message exactly which routes were raised.
- [ ] Editor and above: everything else that writes. Nothing to change beyond the central Viewer rule; server actions switch to the `*Write` helpers.
- [ ] Mark POST routes that only read (search, signed download links) with `viewerMayPost`. Upload-link creation stays Editor and above.
- [ ] Remove the deprecated aliases from `workspace.ts`.
- [ ] Add route tests for one route of each level: refused one role below, allowed at the level.
- [ ] `npm run typecheck`, `npm test`, `npm run lint`, commit.

### Task 3: team management

**Files:** `app/api/workspace/members/route.ts`, `app/api/workspace/members/[userId]/route.ts`, `app/api/workspace/members/invites/**`, `lib/auth/invites.ts`, `lib/auth/provision.ts`, `app/settings/people/*`, their tests.

- [ ] POST member / invite accepts `role` (one of the four). `organization_admin` forces `brandIds` to null. Invite rows store the role; accepting an invite joins with it.
- [ ] PATCH member accepts `role` and `brandIds`.
- [ ] Last-admin rule: the only Organization admin of an organization cannot be removed or demoted (409 with "An organization needs at least one organization admin.").
- [ ] Settings tab renamed "Team": role picker with the four labels and a one-line description of each; brand access picker hidden for Organization admin.
- [ ] New sign-ups are provisioned as `organization_admin` of "<Brand or first name>'s organization".
- [ ] Tests for each rule. `typecheck`, `test`, `lint`, commit.

### Task 4: wording and the connector

**Files:** UI strings across `app/` and `components/`; `lib/mcp/access.ts` and its callers.

- [ ] Replace customer-facing "workspace" with "organization", "owner" with "organization admin", "staff" with "editor". Code identifiers and table names stay. Find with `grep -rnIiE "workspace|owner|staff" --include='*.tsx' app components` and judge each hit: only text a person reads changes.
- [ ] The API-key card is titled "AI keys"; Instagram/Facebook is "Social accounts"; the Claude setup is "Claude connector" everywhere (menu, page title, Support tab, onboarding step). Fix the onboarding text that says "Settings > Connections".
- [ ] Connector follows the person's role: effective access per feature is the lower of the organization's switch and the role's cap (Viewer: read at most; Editor: write except settings-type tools; Brand admin and Organization admin: the switch as is). Tests for a Viewer calling a write tool (refused) and a read tool (allowed).
- [ ] `typecheck`, `test`, `lint`, commit.

### Task 5: isolation tests

**Files:** `lib/auth/__tests__/isolation.test.ts` (new), test helpers.

- [ ] A table-driven test over every route file under `app/api` (discovered from disk, as `route-coverage.test.ts` does): a member of organization A calling with a brand or record id of organization B gets 404, never 200 and never B's data. Routes with their own key (upload links, watch links, worker callbacks, connector) are listed explicitly with the reason they are skipped.
- [ ] Any route that fails is a real bug: fix it in this task and name it in the commit message.
- [ ] `typecheck`, `test`, `lint`, commit.

### Task 6: `/admin` becomes `/support`

**Files:** `git mv app/admin app/support`, `app/api/admin` to `app/api/support`, `components/admin` to `components/support`; `lib/auth/access.ts`, `lib/auth/session.ts`, `lib/auth/workspace.ts`, `lib/onboarding/gate.ts`, `lib/editor/style-view.ts`, `components/layout/user-menu.tsx`, `middleware.ts`, every reference found with `grep -rnE "['\"\x60]/(api/)?admin" app lib components middleware.ts`.

- [ ] `Role = "support" | "user"`. `accessFromClaims` reads `ce_role` of `"admin"` or `"support"` as `support`; new writes store `"support"`. `requireAdmin` becomes `requireSupport`. Message "Admins only." becomes "Nekter Support only.".
- [ ] `SUPPORT_PREFIXES = ["/support", "/api/support"]`. `/admin` and `/admin/*` redirect to the same path under `/support`; `/api/admin/*` answers 308 to `/api/support/*`.
- [ ] Menu item "Nekter Support"; the list of every person is titled "All people"; `/pending` says "Contact Nekter Support" with the support address from `lib/site.ts`.
- [ ] Feature flags: `ce_flags` string array in `app_metadata` (`local_reels`, `skip_onboarding`, `advanced_style`), read into `Access.flags`. `requireLocalReels`, the onboarding skip and `canEditAdvanced` test the flag, not the platform role. The All people page gets a flags editor. Until flags are set on an account, a `support` account keeps the three behaviours (so nothing changes for Jordan on deploy); say so in a code comment with the removal condition.
- [ ] Fix the approve dialog text: "Nekter Support can open the Support area. It gives no access to any organization's brands."
- [ ] Update the tests that reference `/admin`. `typecheck`, `test`, `lint`, commit.

### Task 7: view as an organization

**Files:** `drizzle/0031_support.sql`, `lib/db/schema.ts`, `lib/auth/support-view.ts` (new), `lib/auth/workspace.ts`, `app/api/support/view/route.ts` (new), a banner in the app layout, tests.

- [ ] Table `support_views` (id, support_user_id, workspace_id, started_at, ended_at), RLS on with no policies.
- [ ] POST `/api/support/view` (Support only) writes a row and sets an httpOnly, signed cookie naming the organization, valid 1 hour. DELETE ends it.
- [ ] In `workspace.ts`: when the caller's platform role is `support` and the cookie verifies, `listMemberships`, `findBrand` and `visibleBrandIds` answer as a `viewer` of that organization with every brand, ahead of the caller's own memberships. Because it is a Viewer membership, the central write rule makes it read-only.
- [ ] A fixed banner on every page while viewing: "Viewing <organization> as Nekter Support. Read-only." with "Stop viewing".
- [ ] Tests: Support with the cookie can GET a brand of another organization and cannot POST; a non-Support account with a forged or copied cookie gets nothing; an expired cookie gets nothing; each view writes one row.
- [ ] `typecheck`, `test`, `lint`, commit.

### Task 8: organizations, the shared key, spend

**Files:** `app/support/organizations/page.tsx` (new), `app/support/spend/page.tsx` (new), `app/api/support/workspaces/route.ts`, `app/api/support/spend/route.ts` (new), `lib/credentials/platform.ts`, `lib/support/spend.ts` (new), `drizzle/0031_support.sql`, tests.

- [ ] Organizations page: name, people count, brands, storage used and limit, status; actions disable / enable, set storage limit (the API exists), "View as". A disabled organization's people see "This organization is paused. Contact Nekter Support." with the support address.
- [ ] Shared AI key: read from the env var `PLATFORM_ANTHROPIC_KEY` when set; fall back to today's `PLATFORM_KEY_WORKSPACE_ID` lookup when it is not. With the env var set, no organization is special and every organization's use is recorded.
- [ ] Table `service_costs` (month, service, amount_usd, source `measured` | `entered`, note; unique on month + service).
- [ ] Spend page, per organization for a chosen month: AI spend on Nekter's key from `platform_key_usage`; storage bytes from `media_objects` priced at a per-GB rate constant; cloud editor job cost where the job row records one. Per service: rows from `service_costs`, editable for `entered` services; Anthropic (shared key) and R2 storage are computed and labelled `measured`.
- [ ] Spend alert: env `SPEND_ALERT_TOTAL_USD` and `SPEND_ALERT_ORGANIZATION_USD`; the existing daily cron sends one alert mail per month per threshold crossed, through the existing alert mailer.
- [ ] Tests for the spend sums and the alert rule. `typecheck`, `test`, `lint`, commit.

## Not in this plan

iPhone app role awareness and switcher, organization rename / leave / switcher (part 3), abuse limits on the free allowance (part 4, with the allowance itself), pulling bills from provider APIs (the spend page starts with measured-in-app and entered figures).

## Before going live

1. Jordan approves applying `0029_roles.sql` and `0031_support.sql` to production (both additive).
2. Deploy.
3. Apply `0030_role_backfill.sql`.
4. Set `PLATFORM_ANTHROPIC_KEY` in Vercel.
