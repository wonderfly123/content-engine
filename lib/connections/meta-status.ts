/** What the Meta card in Settings says about each of its two connections. No server code: the card is a client component. */
import type { ChannelConnectionStatus } from "@/lib/db/enums";

export type MetaChannel = "instagram" | "facebook";

export interface MetaConnectionRow {
  channel: string;
  status: ChannelConnectionStatus;
  /** The Page name or @handle the connection check saved, when it has run. */
  accountName: string | null;
}

export interface MetaStatusLine {
  channel: MetaChannel;
  label: string;
  state: "connected" | "reconnect" | "none";
  text: string;
  note: string | null;
}

export const NO_INSTAGRAM_NOTE = "No Instagram professional account is linked to that Page.";

const CHANNELS = [
  ["instagram", "Instagram"],
  ["facebook", "Facebook"],
] as const;

export function metaStatusLines(rows: MetaConnectionRow[]): MetaStatusLine[] {
  const facebookConnected = rows.some((r) => r.channel === "facebook" && r.status === "connected");
  return CHANNELS.map(([channel, label]) => {
    const row = rows.find((r) => r.channel === channel);
    if (!row) {
      const note = channel === "instagram" && facebookConnected ? NO_INSTAGRAM_NOTE : null;
      return { channel, label, state: "none", text: "Not connected", note };
    }
    if (row.status !== "connected") return { channel, label, state: "reconnect", text: "Needs reconnecting", note: null };
    const text = row.accountName ? `Connected: ${row.accountName}` : "Connected";
    return { channel, label, state: "connected", text, note: null };
  });
}

/** "Reconnect" once anything is connected; the button stays primary while there is something to fix or start. */
export function metaButton(lines: MetaStatusLine[]): { label: string; variant: "default" | "outline" } {
  const connected = lines.some((l) => l.state === "connected");
  const broken = lines.some((l) => l.state === "reconnect");
  return { label: connected ? "Reconnect Meta" : "Connect Meta", variant: connected && !broken ? "outline" : "default" };
}
