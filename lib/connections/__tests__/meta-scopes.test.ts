import { afterEach, describe, expect, it, vi } from "vitest";
import { META_BASE_SCOPES, META_COMMENTS_SCOPE, META_MESSAGES_SCOPE, metaScopes } from "../meta-scopes";
import { extraScopeWorkspaceIds, metaScopesForWorkspace } from "../meta-scopes-workspace";

const MESSAGES = [META_MESSAGES_SCOPE, "pages_manage_metadata"];
const ADS = ["ads_read", "business_management"];
const ALL_ON = { comments: "1", messages: "1", ads: "1" };
const EVERYTHING = [...META_BASE_SCOPES, META_COMMENTS_SCOPE, ...MESSAGES, ...ADS];

afterEach(() => vi.unstubAllEnvs());

describe("metaScopes", () => {
  it("asks a listed organization for each group only when its switch is on", () => {
    expect(metaScopes(true, {})).toEqual([...META_BASE_SCOPES]);
    expect(metaScopes(true, { comments: "0", messages: "0", ads: "0" })).toEqual([...META_BASE_SCOPES]);
    expect(metaScopes(true, { comments: "1" })).toEqual([...META_BASE_SCOPES, META_COMMENTS_SCOPE]);
    expect(metaScopes(true, { messages: "1" })).toEqual([...META_BASE_SCOPES, ...MESSAGES]);
    expect(metaScopes(true, { ads: "1" })).toEqual([...META_BASE_SCOPES, ...ADS]);
    expect(metaScopes(true, ALL_ON)).toEqual(EVERYTHING);
  });

  it("asks an organization that is not listed for the base permissions only", () => {
    expect(metaScopes(false, ALL_ON)).toEqual([...META_BASE_SCOPES]);
    expect(META_BASE_SCOPES).toHaveLength(7);
  });
});

describe("metaScopesForWorkspace", () => {
  const switchOn = () => {
    vi.stubEnv("NEXT_PUBLIC_META_COMMENTS_SCOPE", "1");
    vi.stubEnv("NEXT_PUBLIC_META_MESSAGES_SCOPE", "1");
    vi.stubEnv("NEXT_PUBLIC_META_ADS_SCOPE", "1");
  };

  it("reads the list: trimmed, any case, empty entries dropped", () => {
    expect([...extraScopeWorkspaceIds({ META_EXTRA_SCOPE_WORKSPACE_IDS: " AAA , ,bbb," })]).toEqual(["aaa", "bbb"]);
    expect(extraScopeWorkspaceIds({}).size).toBe(0);
  });

  it("gives the optional permissions to listed organizations only", () => {
    switchOn();
    vi.stubEnv("META_EXTRA_SCOPE_WORKSPACE_IDS", "Org-A, org-b");
    expect(metaScopesForWorkspace("org-a")).toEqual(EVERYTHING);
    expect(metaScopesForWorkspace("ORG-B")).toEqual(EVERYTHING);
    expect(metaScopesForWorkspace("org-c")).toEqual([...META_BASE_SCOPES]);
  });

  it("gives no organization the optional permissions while the list is empty or unset", () => {
    switchOn();
    for (const list of ["", " , ", undefined]) {
      vi.stubEnv("META_EXTRA_SCOPE_WORKSPACE_IDS", list);
      expect(metaScopesForWorkspace("org-a")).toEqual([...META_BASE_SCOPES]);
    }
  });
});
