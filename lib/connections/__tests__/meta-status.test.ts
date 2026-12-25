import { describe, expect, it } from "vitest";
import { metaButton, metaStatusLines, NO_INSTAGRAM_NOTE, type MetaConnectionRow } from "../meta-status";

const row = (channel: string, status: MetaConnectionRow["status"] = "connected", accountName: string | null = null) => ({ channel, status, accountName });
const read = (rows: MetaConnectionRow[]) => {
  const lines = metaStatusLines(rows);
  return { text: lines.map((l) => l.text), note: lines[0].note, button: metaButton(lines) };
};

describe("Meta card status", () => {
  it("offers to connect when there is nothing", () => {
    expect(read([])).toEqual({ text: ["Not connected", "Not connected"], note: null, button: { label: "Connect Meta", variant: "default" } });
  });

  it("names the accounts when the check saved them", () => {
    expect(read([row("facebook", "connected", "My Page"), row("instagram", "connected", "@me")])).toEqual({
      text: ["Connected: @me", "Connected: My Page"],
      note: null,
      button: { label: "Reconnect Meta", variant: "outline" },
    });
    expect(read([row("facebook"), row("instagram")]).text).toEqual(["Connected", "Connected"]);
  });

  it("says when the Page has no Instagram account", () => {
    expect(read([row("facebook")])).toMatchObject({ text: ["Not connected", "Connected"], note: NO_INSTAGRAM_NOTE });
  });

  it.each(["expired", "revoked", "error"] as const)("keeps the primary button for a connection that is %s", (status) => {
    expect(read([row("facebook"), row("instagram", status)])).toMatchObject({
      text: ["Needs reconnecting", "Connected"],
      note: null,
      button: { label: "Reconnect Meta", variant: "default" },
    });
    expect(read([row("facebook", status), row("instagram", status)]).button).toEqual({ label: "Connect Meta", variant: "default" });
  });
});
