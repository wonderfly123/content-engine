import { describe, expect, it } from "vitest";
import { CostGuard, DEFAULT_MAX_COST_USD, estimateTagUsd } from "../cost-guard";

describe("CostGuard", () => {
  it("reserves until the ceiling would be passed, then refuses for good", () => {
    const g = new CostGuard(0.01);
    expect(g.tryReserve(0.004)).toBe(true);
    expect(g.tryReserve(0.004)).toBe(true);
    expect(g.tryReserve(0.004)).toBe(false); // 0.012 > 0.01
    expect(g.hitCeiling).toBe(true);
    g.release(0.004);
    expect(g.tryReserve(0.001)).toBe(false); // sticky: the run winds down
  });

  it("counts what was really spent, not what was projected", () => {
    const g = new CostGuard(0.01);
    expect(g.tryReserve(0.005)).toBe(true);
    g.settle(0.005, 0.002);
    expect(g.spentUsd).toBeCloseTo(0.002, 6);
    expect(g.tryReserve(0.005)).toBe(true);
    expect(g.tryReserve(0.005)).toBe(false); // 0.002 + 0.005 reserved + 0.005 > 0.01
  });

  it("concurrent files cannot overshoot: reservations count against the ceiling", () => {
    const g = new CostGuard(0.02);
    const granted = Array.from({ length: 10 }, () => g.tryReserve(0.0046)).filter(Boolean).length;
    expect(granted).toBe(4); // 4 * 0.0046 = 0.0184; the fifth would pass 0.02
  });

  it("a file that ends before tagging gives its reservation back", () => {
    const g = new CostGuard(0.005);
    expect(g.tryReserve(0.0046)).toBe(true);
    g.release(0.0046);
    expect(g.spentUsd).toBe(0);
    expect(g.tryReserve(0.0046)).toBe(true);
  });

  it("a zero ceiling takes nothing, and a bad ceiling is refused", () => {
    expect(new CostGuard(0).tryReserve(0.0001)).toBe(false);
    expect(() => new CostGuard(-1)).toThrow();
    expect(() => new CostGuard(NaN)).toThrow();
  });

  it("says whether a retry still fits", () => {
    const g = new CostGuard(0.01);
    g.tryReserve(0.005);
    expect(g.canSpend(0.004)).toBe(true);
    expect(g.canSpend(0.006)).toBe(false);
  });

  it("has a sane default and per-kind estimates", () => {
    expect(DEFAULT_MAX_COST_USD).toBeGreaterThan(5);
    expect(estimateTagUsd("video")).toBeGreaterThan(estimateTagUsd("image"));
  });
});
