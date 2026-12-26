/** The publish sweep for TikTok posts: the id is saved before the upload, and a post is only tried again when it cannot be up already. */
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
import type { PublishCheck, Publisher } from "@/lib/publishing";
import { publishDuePosts } from "../publish";
import { TIKTOK_UNCONFIRMED } from "../publish-tiktok";
import { makeFakeDb } from "./_helpers";

const HOUR = 3_600_000;
const tiktok = { privacy: "SELF_ONLY", allowComment: false, allowDuet: false, allowStitch: false, yourBrand: false, brandedContent: false };

function setup(post: Record<string, unknown> = {}, publisher: Partial<Publisher> = {}) {
  const db = makeFakeDb({
    posts: [{ id: "p1", draftId: "d1", brandId: "b1", channel: "tiktok", status: "queued", scheduledFor: new Date(Date.now() - 60_000), externalContainerId: null, publishAttempts: 0, lastErrorAt: null, updatedAt: new Date(), ...post }],
    drafts: [{ id: "d1", format: "reel", caption: "hello", metaJson: { tiktok, coverAtMs: 500 } }],
    draft_assets: [], assets: [], channel_connections: [], events: [],
  });
  const pub = { connect: vi.fn(), publish: vi.fn(), fetchAnalytics: vi.fn(), refreshToken: vi.fn(), ...publisher } as unknown as Publisher;
  const run = () => publishDuePosts({ db: db as never, getPublisherFor: () => pub, mailFailure: vi.fn(), onPublished: vi.fn() } as never);
  return { run, pub, row: () => db.store.get("posts")![0] as Record<string, unknown> };
}
const publishing = (check: PublishCheck | Error, age = 60_000, containerId: string | null = "v1") =>
  setup({ status: "publishing", externalContainerId: containerId, updatedAt: new Date(Date.now() - age) }, { checkPublish: vi.fn(async () => { if (check instanceof Error) throw check; return check; }) });

describe("publishing to TikTok", () => {
  it("passes the TikTok choices, saves the id before the upload ends, and waits", async () => {
    let savedDuring: unknown;
    const s = setup({ externalContainerId: "from-an-earlier-try" });
    vi.mocked(s.pub.publish).mockImplementation(async (_post, _assets, hooks) => {
      expect(s.row().externalContainerId).toBeNull();
      await hooks?.onContainer?.("v1");
      savedDuring = s.row().externalContainerId;
      return { externalId: "", url: "", pending: true, containerId: "v1" };
    });
    await s.run();
    expect(vi.mocked(s.pub.publish).mock.calls[0][0]).toMatchObject({ channel: "tiktok", tiktok, thumb_offset_ms: 500 });
    expect(savedDuring).toBe("v1");
    expect(s.row()).toMatchObject({ status: "publishing", externalContainerId: "v1" });
  });

  it("marks the post published when TikTok says so", async () => {
    const s = publishing({ state: "published", externalId: "75", url: "https://www.tiktok.com/@coco/video/75" });
    await s.run();
    expect(s.row()).toMatchObject({ status: "published", externalPostId: "75", externalUrl: "https://www.tiktok.com/@coco/video/75" });
  });

  it("tries again only when TikTok's reason allows it", async () => {
    const again = publishing({ state: "failed", reason: "TikTok had a problem on its side.", retry: true });
    await again.run();
    expect(again.row()).toMatchObject({ status: "failed", publishAttempts: 1 });
    const final = publishing({ state: "failed", reason: "spam", retry: false });
    await final.run();
    expect(final.row()).toMatchObject({ status: "failed", publishAttempts: 3 });
  });

  it("waits while it is processing, or while TikTok cannot be reached", async () => {
    for (const s of [publishing({ state: "processing" }, 5 * HOUR), publishing({ state: "uploading" }), publishing(new Error("down"), 5 * HOUR)]) {
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      await s.run();
      quiet.mockRestore();
      expect(s.row().status).toBe("publishing");
    }
  });

  it("after a day without an answer it stops for good and asks a person to look", async () => {
    const s = publishing({ state: "processing" }, 25 * HOUR);
    await s.run();
    expect(s.row()).toMatchObject({ status: "failed", publishAttempts: 3, publishError: TIKTOK_UNCONFIRMED });
  });

  it("tries again when the upload never finished, or never started", async () => {
    const cut = publishing({ state: "uploading" }, 2 * HOUR);
    await cut.run();
    expect(cut.row()).toMatchObject({ status: "failed", publishAttempts: 1 });
    const early = publishing({ state: "processing" }, 60_000, null);
    await early.run();
    expect(early.row().status).toBe("publishing");
    const stopped = publishing({ state: "processing" }, HOUR, null);
    await stopped.run();
    expect(stopped.row()).toMatchObject({ status: "failed", publishAttempts: 1 });
  });
});
