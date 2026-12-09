import { describe, expect, it } from "vitest";
import { withPendingAccepts } from "../pending-accepts";
import { listedOn } from "../review-lists";

const cut = (ref: string, stage = "cut_review") => ({ ref, stage, finishing: false, changesRequested: false }) as never;

describe("withPendingAccepts", () => {
  it("moves a cut being accepted out of Review and edit at once", () => {
    const shown = withPendingAccepts([cut("a"), cut("b")], new Set(["a"]));
    expect(shown.filter((c) => listedOn("cuts", c)).map((c: { ref: string }) => c.ref)).toEqual(["b"]);
    expect(shown.filter((c) => listedOn("final", c)).map((c: { ref: string }) => c.ref)).toEqual(["a"]);
  });
  it("leaves cuts already past the first review alone", () => {
    const [c] = withPendingAccepts([cut("a", "final_review")], new Set(["a"]));
    expect((c as { finishing: boolean }).finishing).toBe(false);
  });
  it("changes nothing with no accept in flight", () => {
    const list = [cut("a")];
    expect(withPendingAccepts(list, new Set())).toEqual(list);
  });
});
