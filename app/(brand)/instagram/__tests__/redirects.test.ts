import { describe, expect, it } from "vitest";
import config from "@/next.config";

describe("old Scheduled page", () => {
  it("redirects /instagram/scheduled to /calendar and leaves the query string to Next.js", async () => {
    const rules = (await config.redirects?.()) ?? [];
    const rule = rules.find((r) => r.source === "/instagram/scheduled");
    expect(rule).toBeDefined();
    expect(rule!.destination).toBe("/calendar");
    // Next.js passes ?post=<id> (and ?brand=) through unless the destination sets its own query.
    expect(rule!.destination).not.toContain("?");
  });
});
