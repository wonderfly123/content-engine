/**
 * A new route cannot forget the ownership check: every handler under app/api must be wrapped in
 * `guard(...)` and its file must call one of the access functions. Cron routes authenticate with
 * the cron secret instead and must use `withCronAuth`.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
// `requireConversation` (lib/conversations/access.ts) is built on requireUser + listMemberships:
// threads reach their workspace directly rather than through a brand. `requireMedia`
// (lib/media/access.ts) is built the same way for media objects on R2.
const CHECKS = /\b(requireUser|requireWorkspace|requireOrganizationAdmin|requireBrand|requireBrandAdmin|requireBrandBySlug|requireOwned|requireOwnedBrandAdmin|requireLocalReels|listBrandIds|requireSupport|requireConversation|requireConversationBrandAdmin|requireMedia)\s*\(/;

/**
 * Routes that can never carry a session, so they prove the caller another way. Each one is held to
 * exactly that way below; add to this list only with the same care. *  - Salesmsg's webhook: Salesmsg calls it with a shared secret in ?token=. The handler is wrapped in
 *    `withSalesmsgToken` (lib/conversations/texting.ts), which refuses with 403, before any database
 *    work, unless the token matches SALESMSG_WEBHOOK_SECRET (and refuses everything when it is not set).
 *  - Meta's Instagram webhook: Meta calls it with our verify token (the GET handshake) and signs every POST with an
 *    HMAC-SHA256 of the raw body under META_APP_SECRET. Both methods are wrapped in `withMetaSignature`
 *    (lib/instagram-messages/webhook.ts), which refuses with 403, before any database work, unless that proof holds
 *    (and refuses everything while the secret or token is not set).
 *  - Upload links (app/api/u/[token]/uploads/...): the signed token in the path is the key. Each
 *    handler is wrapped in `withUploadLink` (lib/conversations/upload-link.ts), which refuses with
 *    403, before any other work, unless the token verifies, then opens only the thread it names.
 *  - The optimizer worker's callback (workers/optimize on Modal): the worker signs the raw body
 *    with an HMAC-SHA256 of MODAL_OPTIMIZE_SECRET. The handler is wrapped in `withWorkerSignature`
 *    (lib/media/worker-signature.ts), which refuses with 403, before any database work, unless the
 *    X-Nekter-Signature matches (and refuses everything when the secret is not set).
 *  - The editor worker (workers/editor on Modal), both with MODAL_EDITOR_SECRET
 *    (lib/editor/worker-auth.ts), each refusing with 403 before any database work and refusing
 *    everything while the secret is not set:
 *      - its upload-link requests carry it as a bearer token (`withEditorBearer`);
 *      - its result callback signs the raw body with it, HMAC-SHA256 (`withEditorSignature`).
 *  - Claude's connector (app/api/mcp): it has no session cookie; every method is wrapped in
 *    `withMcpBearer` (lib/mcp/auth.ts), which verifies the OAuth access token with `getAccess()` and
 *    refuses with 401 (and a WWW-Authenticate pointer) without one, 403 for an inactive user. The tools
 *    behind it call requireUser / requireBrand like any route, then check the workspace's Claude switches.
 *  - The skill download (app/api/mcp/skill): `curl ... | tar -xz` on a person's own computer has no session. The handler
 *    is wrapped in `withSkillToken` (lib/mcp/skill-token.ts), which refuses with 403, before any other work, unless the
 *    `?token=` verifies: a 15 minute HMAC of the user id that get_editor_setup issues to a signed-in connector caller.
 *    It returns only the editor skill (platform-wide text and scripts), never workspace data.
 */
const SIGNED_BY_PROVIDER: Record<string, { wrapper: string; module: string; verifier: string }> = {
  "app/api/mcp/route.ts": { wrapper: "withMcpBearer", module: "lib/mcp/auth.ts", verifier: "getAccess" },
  "app/api/mcp/skill/route.ts": { wrapper: "withSkillToken", module: "lib/mcp/skill-token.ts", verifier: "verifySkillToken" },
  "app/api/salesmsg/sms/route.ts": { wrapper: "withSalesmsgToken", module: "lib/conversations/texting.ts", verifier: "isValidWebhookToken" },
  "app/api/webhooks/instagram/route.ts": { wrapper: "withMetaSignature", module: "lib/instagram-messages/webhook.ts", verifier: "isValidMetaSignature" },
  "app/api/w/[token]/route.ts": { wrapper: "withWatchLink", module: "lib/conversations/upload-link.ts", verifier: "verifyWatchToken" },
  "app/api/u/[token]/uploads/route.ts": { wrapper: "withUploadLink", module: "lib/conversations/upload-link.ts", verifier: "verifyUploadToken" },
  "app/api/u/[token]/uploads/[mediaId]/parts/route.ts": { wrapper: "withUploadLink", module: "lib/conversations/upload-link.ts", verifier: "verifyUploadToken" },
  "app/api/u/[token]/uploads/[mediaId]/complete/route.ts": { wrapper: "withUploadLink", module: "lib/conversations/upload-link.ts", verifier: "verifyUploadToken" },
  "app/api/u/[token]/uploads/[mediaId]/abort/route.ts": { wrapper: "withUploadLink", module: "lib/conversations/upload-link.ts", verifier: "verifyUploadToken" },
  "app/api/u/[token]/uploads/done/route.ts": { wrapper: "withUploadLink", module: "lib/conversations/upload-link.ts", verifier: "verifyUploadToken" },
  "app/api/media/optimized/route.ts": { wrapper: "withWorkerSignature", module: "lib/media/worker-signature.ts", verifier: "isValidWorkerSignature" },
  "app/api/media/frames/route.ts": { wrapper: "withWorkerSignature", module: "lib/media/worker-signature.ts", verifier: "isValidWorkerSignature" },
  "app/api/media/render/route.ts": { wrapper: "withRenderSignature", module: "lib/media/render-worker.ts", verifier: "renderSignatureValid" },
  "app/api/editor/uploads/route.ts": { wrapper: "withEditorBearer", module: "lib/editor/worker-auth.ts", verifier: "isValidEditorBearer" },
  "app/api/editor/callback/route.ts": { wrapper: "withEditorSignature", module: "lib/editor/worker-auth.ts", verifier: "isValidWorkerSignature" },
  "app/api/editor/progress/route.ts": { wrapper: "withEditorSignature", module: "lib/editor/worker-auth.ts", verifier: "isValidWorkerSignature" },
};

function routes(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") out.push(...routes(rel));
    } else if (entry.name === "route.ts") out.push(rel);
  }
  return out;
}

const all = routes("app/api");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

describe("every API route goes through the access layer", () => {
  it("finds the routes", () => {
    expect(all.length).toBeGreaterThan(40);
  });

  it.each(all.filter((f) => !f.startsWith("app/api/cron/") && !(f in SIGNED_BY_PROVIDER)))("%s", (file) => {
    const source = read(file);
    const bare = [...source.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PATCH|PUT|DELETE)\b/g)].map((m) => m[1]);
    expect(bare, "handlers must be `export const METHOD = guard(...)`").toEqual([]);
    const handlers = [...source.matchAll(/export\s+const\s+(GET|POST|PATCH|PUT|DELETE)\s*=\s*(\w+)/g)];
    expect(handlers.length).toBeGreaterThan(0);
    for (const [, method, wrapper] of handlers) expect(wrapper, `${method} must be wrapped in guard(...)`).toBe("guard");
    expect(source).toMatch(/from\s+["']@\/lib\/auth\/workspace["']/);
    expect(CHECKS.test(source), "the file must call an access check").toBe(true);
  });

  it.each(Object.entries(SIGNED_BY_PROVIDER))("%s checks the provider's signature instead of a session", (file, { wrapper, module, verifier }) => {
    const source = read(file);
    expect(source).not.toMatch(/export\s+(?:async\s+)?function\s+(GET|POST|PATCH|PUT|DELETE)\b/);
    const handlers = [...source.matchAll(/export\s+const\s+(GET|POST|PATCH|PUT|DELETE)\s*=\s*(\w+)/g)];
    expect(handlers.length).toBeGreaterThan(0);
    for (const [, method, used] of handlers) expect(used, `${method} must be wrapped in ${wrapper}(...)`).toBe(wrapper);
    expect(source).toMatch(new RegExp(`from\\s+["']@/${module.replace(/\.ts$/, "")}["']`));
    // The wrapper itself verifies the signature and answers 403 otherwise.
    const lib = read(module);
    const body = lib.slice(lib.indexOf(`export function ${wrapper}(`));
    expect(body.length).toBeLessThan(lib.length);
    expect(body).toMatch(new RegExp(`${verifier}\\s*\\(`));
    expect(body).toMatch(/status:\s*403/);
  });

  it.each(all.filter((f) => f.startsWith("app/api/cron/")))("%s uses the cron secret", (file) => {
    const source = read(file);
    const handlers = [...source.matchAll(/export\s+const\s+(GET|POST)\s*=\s*(\w+)/g)];
    expect(handlers.length).toBeGreaterThan(0);
    for (const [, , wrapper] of handlers) expect(wrapper).toBe("withCronAuth");
    expect(source).not.toMatch(/export\s+(?:async\s+)?function\s+(GET|POST|PATCH|PUT|DELETE)\b/);
  });
});

// ---------------------------------------------------------------------------------------------
// Roles (lib/auth/roles.ts): no old names, a named minimum role on the routes above Editor, and a
// write guard on every server action.
// ---------------------------------------------------------------------------------------------

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== ".next") out.push(...sources(rel));
    } else if (/\.tsx?$/.test(entry.name)) out.push(rel);
  }
  return out;
}

const THIS_FILE = "lib/auth/__tests__/route-coverage.test.ts";
const everySource = ["app", "lib", "components"].flatMap(sources).filter((f) => f !== THIS_FILE);

describe("the old owner guards are gone", () => {
  it("no file references requireOwner, requireBrandOwner, tryOwner or OWNER_ONLY", () => {
    const old = /\b(requireOwner|requireBrandOwner|tryOwner|OWNER_ONLY)\b/;
    expect(everySource.filter((f) => old.test(read(f)))).toEqual([]);
  });
});

/** Organization admin only: organization settings, people, AI keys, connector switches, new brands. */
const ORGANIZATION_ADMIN_ROUTES = [
  "app/api/brands/route.ts",
  "app/api/workspace/mcp-access/route.ts",
  "app/api/workspace/members/route.ts",
  "app/api/workspace/members/[userId]/route.ts",
  "app/api/workspace/members/invites/[id]/route.ts",
  "app/api/workspace/members/invites/[id]/resend/route.ts",
];

/**
 * Brand admin and above: brand settings, Instagram/Facebook, music, clip retention, permanent delete, and the
 * act of approving, scheduling or posting. Editing a draft, leaving a note or sending a cut for review stay Editor.
 */
const BRAND_ADMIN_ROUTES = [
  "app/api/brands/[id]/route.ts",
  "app/api/brands/[id]/comment-replies/route.ts",
  "app/api/brands/[id]/comment-replies/[replyId]/route.ts",
  "app/api/brands/[id]/music/route.ts",
  "app/api/brands/[id]/storage/route.ts",
  "app/api/assets/purge/route.ts",
  "app/api/oauth/meta/callback/route.ts",
  "app/api/oauth/tiktok/start/route.ts",
  "app/api/oauth/tiktok/callback/route.ts",
  "app/api/tiktok/account/route.ts",
  "app/api/tiktok/creator/route.ts",
  "app/api/briefs/[id]/approve/route.ts",
  "app/api/drafts/[id]/approve/route.ts",
  "app/api/posts/[id]/route.ts",
  "app/api/posts/[id]/schedule/route.ts",
  "app/api/reels/schedule/route.ts",
  "app/api/conversations/[id]/approve/route.ts",
  "app/api/conversations/[id]/schedule/route.ts",
  "app/api/conversations/[id]/campaign/route.ts",
  "app/api/w/[token]/route.ts",
];

const BRAND_ADMIN_CHECK = /\b(requireBrandAdmin|requireOwnedBrandAdmin|requireConversationBrandAdmin)\s*\(|\batLeast\s*\(\s*[\w.]+\s*,\s*"brand_admin"/;

describe("routes above Editor name their minimum role", () => {
  it.each(ORGANIZATION_ADMIN_ROUTES)("%s needs an organization admin", (file) => {
    expect(all).toContain(file);
    expect(read(file)).toMatch(/\brequireOrganizationAdmin\s*\(/);
  });
  it.each(BRAND_ADMIN_ROUTES)("%s needs a brand admin", (file) => {
    expect(all).toContain(file);
    expect(read(file)).toMatch(BRAND_ADMIN_CHECK);
  });
});

/** A server action that writes checks the person's role: a `*Write` helper (refuses a Viewer), an organization admin check, or atLeast(...). */
const ACTION_WRITE_GUARD = /\b(tryBrandWrite|tryOwnedWrite|tryWorkspaceWrite|tryOrganizationAdmin)\s*\(|\batLeast\s*\(/;

/** Actions that do not write organization content, each with the reason. */
const ACTION_READ_ONLY: Record<string, string> = {
  "app/settings/phone-actions.ts#removePhone": "removes only the caller's own mobile number (personal data, no organization content); every role may, so a person who was made a Viewer can still take their number off",
};

const actionFiles = everySource.filter((f) => /^\s*["']use server["']/.test(read(f)));

function actionsOf(file: string): { name: string; body: string }[] {
  const source = read(file);
  const starts = [...source.matchAll(/^export\s+async\s+function\s+(\w+)/gm)];
  return starts.map((m, i) => ({ name: m[1], body: source.slice(m.index!, starts[i + 1]?.index ?? source.length) }));
}

describe("every server action that writes checks the person's role", () => {
  it("finds the server action files", () => {
    expect(actionFiles.length).toBeGreaterThanOrEqual(4);
  });
  it("every allow-listed read-only action still exists", () => {
    for (const key of Object.keys(ACTION_READ_ONLY)) {
      const [file, name] = key.split("#");
      expect(actionsOf(file).map((a) => a.name), key).toContain(name);
    }
  });
  it.each(actionFiles.flatMap((file) => actionsOf(file).map((a) => [`${file}#${a.name}`, a.body] as const)))("%s", (key, body) => {
    if (key in ACTION_READ_ONLY) return;
    expect(body, "use tryBrandWrite / tryOwnedWrite / tryWorkspaceWrite / tryOrganizationAdmin or atLeast(...)").toMatch(ACTION_WRITE_GUARD);
  });
});
