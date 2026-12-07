import { describe, expect, it } from "vitest";
import { builderRenderTarget } from "@/lib/media/render-worker";

const app = { CF_RENDER_URL: "https://nekter-render.example.workers.dev", CF_RENDER_SECRET: "app-secret" };

describe("builderRenderTarget", () => {
  it("uses the builder's own worker when both its settings are set", () => {
    expect(builderRenderTarget({ ...app, CF_BUILDER_RENDER_URL: "https://nekter-render-builder.example.workers.dev", CF_BUILDER_RENDER_SECRET: "b" })).toEqual({
      url: "https://nekter-render-builder.example.workers.dev",
      secret: "b",
    });
  });

  it("falls back to the app's worker when the builder's is not fully set, or not https", () => {
    expect(builderRenderTarget({ ...app, CF_BUILDER_RENDER_URL: "https://x.workers.dev" })).toEqual({ url: app.CF_RENDER_URL, secret: "app-secret" });
    expect(builderRenderTarget({ ...app, CF_BUILDER_RENDER_URL: "http://localhost:8787", CF_BUILDER_RENDER_SECRET: "b" })).toEqual({ url: app.CF_RENDER_URL, secret: "app-secret" });
  });

  it("is null when neither is set", () => {
    expect(builderRenderTarget({})).toBeNull();
  });
});
