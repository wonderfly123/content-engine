/** The browser side of a brand's music library (/api/brands/[id]/music): listing and uploading. Used by Settings > Music and onboarding. */
export interface Track {
  id: string;
  title: string;
  seconds: number;
  bpm: number | null;
  source: string;
  active: boolean;
  url: string | null;
}

export const musicEndpoint = (brandId: string) => `/api/brands/${encodeURIComponent(brandId)}/music`;

/** The query key both screens cache a brand's tracks under. */
export const musicQueryKey = (brandId: string) => ["brand-music", brandId];

export async function loadTracks(brandId: string): Promise<Track[]> {
  const res = await fetch(musicEndpoint(brandId), { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as { tracks?: Track[]; error?: string };
  if (!res.ok || !json.tracks) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json.tracks;
}

/** The file's length in seconds, read by the browser (no upload needed). */
function durationOf(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    const url = URL.createObjectURL(file);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(audio.duration);
    };
    audio.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`${file.name} couldn't be read as audio.`));
    };
    audio.src = url;
  });
}

async function post<T>(brandId: string, body: unknown): Promise<T> {
  const res = await fetch(musicEndpoint(brandId), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

export async function uploadTrack(brandId: string, file: File): Promise<void> {
  const seconds = await durationOf(file);
  const { key, url } = await post<{ key: string; url: string }>(brandId, { action: "start", filename: file.name, size: file.size });
  const put = await fetch(url, { method: "PUT", body: file, headers: { "Content-Type": file.type || "audio/mpeg" } });
  if (!put.ok) throw new Error(`${file.name} didn't upload (HTTP ${put.status}).`);
  await post(brandId, { action: "finish", key, title: file.name.replace(/\.[a-z0-9]+$/i, ""), seconds });
}
