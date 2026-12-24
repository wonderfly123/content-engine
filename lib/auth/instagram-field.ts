/** Cleans what is typed or pasted into the "instagram.com/" box down to the handle. Client-safe. */
export const HANDLE_MAX = 30;

export function cleanHandleInput(raw: string): string {
  // A pasted profile link: only the path segment after the host is the handle.
  const link = /instagram\.com\/([^/?#]*)/i.exec(raw);
  // Otherwise stop at the first "/", "?" or "#" (the tail of a link typed out), then keep only handle characters.
  const handle = link ? link[1] : raw.replace(/[/?#].*$/, "");
  return handle.replace(/[^A-Za-z0-9._]/g, "").slice(0, HANDLE_MAX);
}
