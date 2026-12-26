import { describe, expect, it } from "vitest";
import { appUrl } from "../app-url";

describe("appUrl", () => {
  it("builds links from APP_URL, else the request origin", () => {
    expect(appUrl("http://req.test", { APP_URL: "https://app.test/" })).toBe("https://app.test");
    expect(appUrl("http://req.test/", {})).toBe("http://req.test");
    expect(appUrl(null, {})).toBe("http://localhost:3000");
  });
});
