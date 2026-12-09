import { describe, expect, it } from "vitest";
import { loginRedirectSearch, safeNext } from "../return-path";

describe("safeNext", () => {
  it("follows same-site paths, query strings included", () => {
    expect(safeNext("/settings")).toBe("/settings");
    expect(safeNext("/oauth/consent?authorization_id=abc123")).toBe("/oauth/consent?authorization_id=abc123");
  });
  it("sends everything else to the dashboard", () => {
    for (const bad of [null, undefined, "", "dashboard", "https://evil.example/x", "//evil.example", "/\\evil.example", "javascript:alert(1)"]) {
      expect(safeNext(bad)).toBe("/dashboard");
    }
  });
});

describe("loginRedirectSearch", () => {
  it("asks to come back to the consent page, with its query, after sign-in", () => {
    const search = loginRedirectSearch("/oauth/consent", "?authorization_id=abc123");
    expect(search).toBe("?next=%2Foauth%2Fconsent%3Fauthorization_id%3Dabc123");
    // What the login page reads back is the same path.
    expect(safeNext(new URLSearchParams(search).get("next"))).toBe("/oauth/consent?authorization_id=abc123");
  });
  it("keeps dropping the query for every other page", () => {
    expect(loginRedirectSearch("/dashboard", "?x=1")).toBe("");
    expect(loginRedirectSearch("/oauth/consentx", "?authorization_id=abc")).toBe("");
  });
  it("comes back to a linked video in a review list after sign-in", () => {
    const search = loginRedirectSearch("/instagram/final", "?brand=windandsea&cut=4fec6a70-bbc8-44bf-89fa-b2f391ed73ce");
    expect(safeNext(new URLSearchParams(search).get("next"))).toBe("/instagram/final?brand=windandsea&cut=4fec6a70-bbc8-44bf-89fa-b2f391ed73ce");
    expect(loginRedirectSearch("/instagram/final", "?brand=windandsea")).toBe("");
    expect(loginRedirectSearch("/instagram/final/x", "?cut=1")).toBe("");
  });
  it("cannot be made to point off-site", () => {
    // The path is the request's own pathname, so it always starts with a single slash.
    expect(safeNext(new URLSearchParams(loginRedirectSearch("/oauth/consent", "?next=//evil.example")).get("next"))).toMatch(/^\/oauth\/consent\?/);
  });
});
