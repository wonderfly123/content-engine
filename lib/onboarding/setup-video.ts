export interface SetupVideo {
  kind: "file" | "embed";
  src: string;
}

const FILE_PATH = /\.(mp4|mov|webm)$/i;

/** How to show the optional setup how-to video: a plain file, an embed, or nothing. Only https URLs are accepted. */
export function setupVideo(url?: string): SetupVideo | null {
  const raw = url?.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;

  if (FILE_PATH.test(u.pathname)) return { kind: "file", src: u.toString() };

  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  if (host === "youtube.com" || host === "m.youtube.com") {
    const id = u.pathname === "/watch" ? u.searchParams.get("v") : null;
    if (id) return { kind: "embed", src: `https://www.youtube.com/embed/${encodeURIComponent(id)}` };
  }
  if (host === "youtu.be") {
    const id = u.pathname.split("/").filter(Boolean)[0];
    if (id) return { kind: "embed", src: `https://www.youtube.com/embed/${encodeURIComponent(id)}` };
  }
  if (host === "loom.com") {
    const m = u.pathname.match(/^\/share\/([\w-]+)/);
    if (m) return { kind: "embed", src: `https://www.loom.com/embed/${m[1]}` };
  }
  return { kind: "embed", src: u.toString() };
}
