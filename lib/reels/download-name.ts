/** Turns text into a safe file name part: odd characters become spaces, spaces collapse, trailing dots and spaces go. */
const clean = (text: string): string => text.replace(/[^A-Za-z0-9 ._-]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * The name a downloaded cut is saved under: `<title> v<version>.mp4` for a video, `<title> <NN>.jpg` for a slide.
 * Plain ASCII only, so it is safe in a Content-Disposition header and as a file name on any computer.
 */
export function downloadName({ title, version, file }: { title: string; version: number; file: string }): string {
  const base = clean(title).slice(0, 80).replace(/[. ]+$/, "") || "cut";
  const slide = /^slide-(\d{2})\.jpg$/.exec(file);
  if (file === "preview" || file === "final") return `${base} v${version}.mp4`;
  if (slide) return `${base} ${slide[1]}.jpg`;
  return `${base} ${clean(file)}`.trim();
}
