import { describe, expect, it } from "vitest";
import { authorizationServerMetadataUrl, originFromRequest, protectedResourceMetadata, wwwAuthenticate } from "../http";

const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

describe("originFromRequest", () => {
  it("uses https for a public host and http for localhost", () => {
    expect(originFromRequest(req("https://app.nekter.io/x", { host: "app.nekter.io" }))).toBe("https://app.nekter.io");
    expect(originFromRequest(req("http://localhost:3000/x", { host: "localhost:3000" }))).toBe("http://localhost:3000");
  });
  it("trusts the proxy's forwarded host and protocol", () => {
    expect(originFromRequest(req("http://internal/x", { host: "internal", "x-forwarded-host": "app.nekter.io", "x-forwarded-proto": "https" }))).toBe("https://app.nekter.io");
  });
});

describe("discovery documents", () => {
  it("describes the connector as a protected resource of the Supabase authorization server", () => {
    expect(protectedResourceMetadata("https://app.nekter.io", "https://abc.supabase.co/")).toEqual({
      resource: "https://app.nekter.io/api/mcp",
      authorization_servers: ["https://abc.supabase.co/auth/v1"],
      bearer_methods_supported: ["header"],
    });
  });
  it("points at Supabase's own discovery document", () => {
    expect(authorizationServerMetadataUrl("https://abc.supabase.co")).toBe("https://abc.supabase.co/.well-known/oauth-authorization-server/auth/v1");
  });
  it("tells an unauthenticated client where the metadata is", () => {
    expect(wwwAuthenticate("https://app.nekter.io")).toBe('Bearer resource_metadata="https://app.nekter.io/.well-known/oauth-protected-resource"');
  });
});
